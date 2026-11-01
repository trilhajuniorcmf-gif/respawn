// audiocap — captura o som de um app específico no Mac (macOS 13+), via ScreenCaptureKit.
//
// uso:
//   audiocap window <CGWindowID> <prefixo-do-bundle> <pid>  -> só o som do app dono da janela
//   audiocap screen <CGDirectDisplayID> <prefixo-do-bundle> <pid>
//        -> o som de todos os apps, menos o do próprio Respawn
//
// Saída (stdout): PCM float32, 48 kHz, estéreo intercalado.
// Mensagens (stderr): "READY" quando começa, "ERR <motivo>" em caso de erro.
// Termina sozinho quando o app fecha a entrada padrão (stdin).

import AudioToolbox
import CoreMedia
import Foundation
import ScreenCaptureKit

setvbuf(stdout, nil, _IOFBF, 1 << 16)

func say(_ s: String) {
    FileHandle.standardError.write((s + "\n").data(using: .utf8)!)
}
func fail(_ s: String) -> Never {
    say("ERR " + s)
    exit(1)
}

let args = CommandLine.arguments
guard args.count >= 3 else { fail("uso: audiocap window|screen <id> [prefixo] [pid]") }
let mode = args[1]
let targetID = UInt32(args[2]) ?? 0
let bundlePrefix = args.count > 3 ? args[3] : ""
let ownPid: pid_t = args.count > 4 ? (pid_t(args[4]) ?? -1) : -1

final class Receiver: NSObject, SCStreamOutput, SCStreamDelegate {
    private var pcm = [Float]()

    func stream(_ stream: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .audio, sb.isValid else { return }
        let frames = CMSampleBufferGetNumSamples(sb)
        guard frames > 0 else { return }
        if pcm.count < frames * 2 { pcm = [Float](repeating: 0, count: frames * 2) }
        do {
            try sb.withAudioBufferList { list, _ in
                if list.count >= 2, let l = list[0].mData, let r = list[1].mData {
                    // formato separado por canal (o padrão do ScreenCaptureKit)
                    let lp = l.assumingMemoryBound(to: Float.self)
                    let rp = r.assumingMemoryBound(to: Float.self)
                    for i in 0..<frames { pcm[2 * i] = lp[i]; pcm[2 * i + 1] = rp[i] }
                } else if list.count == 1, let d = list[0].mData {
                    let p = d.assumingMemoryBound(to: Float.self)
                    let ch = Int(list[0].mNumberChannels)
                    if ch >= 2 {
                        for i in 0..<frames { pcm[2 * i] = p[i * ch]; pcm[2 * i + 1] = p[i * ch + 1] }
                    } else {
                        for i in 0..<frames { pcm[2 * i] = p[i]; pcm[2 * i + 1] = p[i] }
                    }
                } else {
                    return
                }
                pcm.withUnsafeBytes { raw in
                    _ = fwrite(raw.baseAddress, 1, frames * 8, stdout)
                }
                fflush(stdout)
            }
        } catch {
            // amostra inválida: ignora
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        fail("a captura parou: \(error.localizedDescription)")
    }
}

let receiver = Receiver()
var activeStream: SCStream?

Task {
    do {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
        guard let firstDisplay = content.displays.first else { fail("nenhuma tela encontrada") }
        let ownApps = content.applications.filter { app in
            app.processID == ownPid || (!bundlePrefix.isEmpty && app.bundleIdentifier.hasPrefix(bundlePrefix))
        }

        let filter: SCContentFilter
        if mode == "window" {
            guard let window = content.windows.first(where: { $0.windowID == targetID }) else {
                fail("janela não encontrada")
            }
            guard let app = window.owningApplication else { fail("programa da janela não encontrado") }
            let display = content.displays.first(where: { $0.frame.intersects(window.frame) }) ?? firstDisplay
            filter = SCContentFilter(display: display, including: [app], exceptingWindows: [])
        } else {
            let display = content.displays.first(where: { $0.displayID == targetID }) ?? firstDisplay
            filter = SCContentFilter(display: display, excludingApplications: ownApps, exceptingWindows: [])
        }

        let cfg = SCStreamConfiguration()
        cfg.capturesAudio = true
        cfg.excludesCurrentProcessAudio = true
        cfg.sampleRate = 48000
        cfg.channelCount = 2
        // a imagem é capturada pelo próprio app; aqui só o som importa
        cfg.width = 2
        cfg.height = 2
        cfg.minimumFrameInterval = CMTime(value: 1, timescale: 2)
        cfg.queueDepth = 3

        let stream = SCStream(filter: filter, configuration: cfg, delegate: receiver)
        try stream.addStreamOutput(receiver, type: .audio, sampleHandlerQueue: DispatchQueue(label: "nc.audio"))
        try stream.addStreamOutput(receiver, type: .screen, sampleHandlerQueue: DispatchQueue(label: "nc.video"))
        try await stream.startCapture()
        activeStream = stream
        say("READY")
    } catch {
        fail(error.localizedDescription)
    }
}

// sai quando o app fecha a entrada padrão
Thread.detachNewThread {
    var buf = [UInt8](repeating: 0, count: 64)
    while read(0, &buf, 64) > 0 {}
    exit(0)
}

dispatchMain()

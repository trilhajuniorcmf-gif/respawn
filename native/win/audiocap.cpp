// audiocap.exe — captura o som de um programa específico no Windows 11
// (mesmo recurso que o Discord usa: WASAPI "process loopback").
//
// uso:
//   audiocap window  <HWND>  -> só o som do programa dono da janela (e dos processos filhos)
//   audiocap exclude <PID>   -> todo o som do PC, menos o desse processo (o próprio Respawn)
//
// Saída (stdout): PCM float32, 48 kHz, estéreo intercalado.
// Mensagens (stderr): "READY" quando começa, "ERR <motivo>" em caso de erro.
// Termina sozinho quando o app fecha a entrada padrão (stdin).

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <audioclientactivationparams.h>
#include <wrl/implements.h>
#include <wrl/client.h>
#include <cstdarg>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cwchar>
#include <algorithm>
#include <thread>
#include <vector>

using Microsoft::WRL::ClassicCom;
using Microsoft::WRL::ComPtr;
using Microsoft::WRL::FtmBase;
using Microsoft::WRL::Make;
using Microsoft::WRL::RuntimeClass;
using Microsoft::WRL::RuntimeClassFlags;

static void say(const char* fmt, ...) {
    va_list ap;
    va_start(ap, fmt);
    vfprintf(stderr, fmt, ap);
    va_end(ap);
    fputc('\n', stderr);
    fflush(stderr);
}

// Recebe o resultado da ativação assíncrona do cliente de áudio.
class ActivateHandler
    : public RuntimeClass<RuntimeClassFlags<ClassicCom>, FtmBase, IActivateAudioInterfaceCompletionHandler> {
public:
    HANDLE done = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    HRESULT result = E_FAIL;
    ComPtr<IAudioClient> client;

    STDMETHODIMP ActivateCompleted(IActivateAudioInterfaceAsyncOperation* op) override {
        HRESULT hrActivate = E_FAIL;
        ComPtr<IUnknown> unk;
        HRESULT hr = op->GetActivateResult(&hrActivate, &unk);
        result = FAILED(hr) ? hr : hrActivate;
        if (SUCCEEDED(result)) result = unk.As(&client);
        SetEvent(done);
        return S_OK;
    }
};

// Janelas de apps da Microsoft Store ficam dentro de um "ApplicationFrameHost";
// o som vem do processo do app de verdade, que é dono de uma janela filha.
struct ChildSearch { DWORD framePid; DWORD found; };
static BOOL CALLBACK findChildPid(HWND h, LPARAM lp) {
    auto* s = reinterpret_cast<ChildSearch*>(lp);
    DWORD pid = 0;
    GetWindowThreadProcessId(h, &pid);
    if (pid && pid != s->framePid) { s->found = pid; return FALSE; }
    return TRUE;
}
static DWORD pidForWindow(HWND hwnd) {
    if (!IsWindow(hwnd)) return 0;
    DWORD pid = 0;
    GetWindowThreadProcessId(hwnd, &pid);
    wchar_t cls[128] = {0};
    GetClassNameW(hwnd, cls, 127);
    if (wcscmp(cls, L"ApplicationFrameWindow") == 0) {
        ChildSearch s{pid, 0};
        EnumChildWindows(hwnd, findChildPid, reinterpret_cast<LPARAM>(&s));
        if (s.found) pid = s.found;
    }
    return pid;
}

static HRESULT activate(DWORD pid, bool include, ComPtr<IAudioClient>& out) {
    AUDIOCLIENT_ACTIVATION_PARAMS params = {};
    params.ActivationType = AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK;
    params.ProcessLoopbackParams.TargetProcessId = pid;
    params.ProcessLoopbackParams.ProcessLoopbackMode =
        include ? PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE : PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE;

    PROPVARIANT pv = {};
    pv.vt = VT_BLOB;
    pv.blob.cbSize = sizeof(params);
    pv.blob.pBlobData = reinterpret_cast<BYTE*>(&params);

    ComPtr<ActivateHandler> handler = Make<ActivateHandler>();
    ComPtr<IActivateAudioInterfaceAsyncOperation> op;
    HRESULT hr = ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, __uuidof(IAudioClient), &pv,
                                             handler.Get(), &op);
    if (FAILED(hr)) return hr;
    if (WaitForSingleObject(handler->done, 10000) != WAIT_OBJECT_0) return HRESULT_FROM_WIN32(ERROR_TIMEOUT);
    if (FAILED(handler->result)) return handler->result;
    out = handler->client;
    return S_OK;
}

static WAVEFORMATEX makeFormat(bool isFloat) {
    WAVEFORMATEX f = {};
    f.wFormatTag = isFloat ? WAVE_FORMAT_IEEE_FLOAT : WAVE_FORMAT_PCM;
    f.nChannels = 2;
    f.nSamplesPerSec = 48000;
    f.wBitsPerSample = isFloat ? 32 : 16;
    f.nBlockAlign = f.nChannels * f.wBitsPerSample / 8;
    f.nAvgBytesPerSec = f.nSamplesPerSec * f.nBlockAlign;
    return f;
}

int wmain(int argc, wchar_t** argv) {
    if (argc < 3) { say("ERR uso: audiocap window <hwnd> | exclude <pid>"); return 2; }
    const bool include = wcscmp(argv[1], L"window") == 0;
    DWORD pid = 0;
    if (include) pid = pidForWindow(reinterpret_cast<HWND>(static_cast<uintptr_t>(_wcstoui64(argv[2], nullptr, 10))));
    else pid = static_cast<DWORD>(wcstoul(argv[2], nullptr, 10));
    if (!pid) { say("ERR janela nao encontrada"); return 3; }

    CoInitializeEx(nullptr, COINIT_MULTITHREADED);

    // Tenta float 32 bits; se o Windows recusar, usa 16 bits e converte aqui.
    ComPtr<IAudioClient> client;
    bool isFloat = true;
    HRESULT hr = E_FAIL;
    for (int attempt = 0; attempt < 2; ++attempt) {
        isFloat = (attempt == 0);
        client.Reset();
        hr = activate(pid, include, client);
        if (FAILED(hr)) {
            say("ERR o Windows nao liberou a captura de som (0x%08lx). E preciso Windows 11.", static_cast<unsigned long>(hr));
            return 4;
        }
        WAVEFORMATEX fmt = makeFormat(isFloat);
        hr = client->Initialize(AUDCLNT_SHAREMODE_SHARED,
                                AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK |
                                    AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY,
                                200000 /* 20 ms */, 0, &fmt, nullptr);
        if (SUCCEEDED(hr)) break;
    }
    if (FAILED(hr)) { say("ERR nao consegui iniciar o audio (0x%08lx)", static_cast<unsigned long>(hr)); return 5; }

    HANDLE packetReady = CreateEventW(nullptr, FALSE, FALSE, nullptr);
    ComPtr<IAudioCaptureClient> capture;
    if (FAILED(client->SetEventHandle(packetReady)) || FAILED(client->GetService(IID_PPV_ARGS(&capture))) ||
        FAILED(client->Start())) {
        say("ERR nao consegui iniciar a captura");
        return 6;
    }
    say("READY");

    // Quando o app fecha (ou para o som), a entrada padrão é fechada e saímos.
    std::thread([] {
        HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
        char buf[64];
        DWORD n = 0;
        while (ReadFile(in, buf, sizeof buf, &n, nullptr) && n > 0) {}
        ExitProcess(0);
    }).detach();

    HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
    std::vector<float> pcm;
    for (;;) {
        WaitForSingleObject(packetReady, 200);
        UINT32 packet = 0;
        while (SUCCEEDED(capture->GetNextPacketSize(&packet)) && packet > 0) {
            BYTE* data = nullptr;
            UINT32 frames = 0;
            DWORD flags = 0;
            if (FAILED(capture->GetBuffer(&data, &frames, &flags, nullptr, nullptr))) break;
            pcm.resize(static_cast<size_t>(frames) * 2);
            if ((flags & AUDCLNT_BUFFERFLAGS_SILENT) || !data) {
                std::fill(pcm.begin(), pcm.end(), 0.0f);
            } else if (isFloat) {
                memcpy(pcm.data(), data, static_cast<size_t>(frames) * 8);
            } else {
                const int16_t* s = reinterpret_cast<const int16_t*>(data);
                for (size_t i = 0; i < pcm.size(); ++i) pcm[i] = s[i] / 32768.0f;
            }
            capture->ReleaseBuffer(frames);
            DWORD written = 0;
            if (frames && !WriteFile(out, pcm.data(), frames * 8, &written, nullptr)) return 0; // app fechou
        }
    }
}

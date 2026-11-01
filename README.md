# 🎮 Respawn

Voz, câmera e transmissão de tela **com o som da janela** para jogar com a galera: até **6 pessoas por sala**.

- **Windows 11** e **macOS 13 (Ventura) ou mais novo**
- A conexão é direta entre os computadores (WebRTC). O servidor público gratuito do PeerJS só é usado para a galera se encontrar.

## Como instalar

Os instaladores ficam em **Releases** (coluna da direita do repositório).

### Windows
1. Baixe `Respawn-Windows-x.y.z.exe` e abra.
2. Se aparecer **"O Windows protegeu o computador"**, clique em **Mais informações → Executar assim mesmo**. O aviso aparece porque o app não tem certificado pago.

### Mac
1. Abra `Respawn-Mac-x.y.z.dmg` e arraste o **Respawn** para **Aplicativos**.
2. Na primeira vez, abra o **Terminal** e cole:
   ```
   xattr -dr com.apple.quarantine "/Applications/Respawn.app"
   ```
3. Permita **Microfone** e **Câmera** quando o Mac pedir.
4. Para transmitir tela e som: Ajustes do Sistema → Privacidade e Segurança → **Gravação de Tela e Áudio do Sistema** → ative **Respawn** e abra o app de novo.

## Como usar
1. Um de vocês clica em **Gerar**, copia o código da sala e manda para a galera. Todo mundo entra com o **mesmo código**.
2. Clique em **🎮 Squad** para entrar na voz.
3. **📷** liga a câmera. **🖥️** abre a lista de janelas e telas: escolha a janela do jogo, a resolução (720p/1080p), a fluidez (30/60 fps) e se quer mandar o som.
4. A transmissão de alguém aparece em destaque automaticamente. Use **📌** em qualquer vídeo para fixar o destaque, ou dê dois cliques para tela cheia.
5. Passe o mouse sobre o vídeo de um amigo para ajustar **o volume dele**.
6. **⤢** esconde o chat e deixa os vídeos grandes. O botão **GG** manda um GG no chat 😄

### Bom saber
- Quem cria a sala não é "dono": se a pessoa sair, a sala continua e outra pessoa assume sozinha.
- Com mais gente, quem transmite envia uma cópia para cada amigo. Por isso a qualidade se ajusta sozinha para não travar a internet de quem transmite. Em internet fraca, prefira **720p**.
- Serviços com proteção contra cópia (Netflix, Prime Video…) podem aparecer com tela preta para quem assiste.

## Para desenvolver
```
npm install
npm start
```
Os componentes de som ficam em `native/win` (C++, WASAPI process loopback) e `native/mac` (Swift, ScreenCaptureKit). Eles são compilados pelo GitHub Actions. Cada atualização na `main` publica a versão do `package.json` em Releases.

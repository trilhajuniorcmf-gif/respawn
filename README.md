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
5. Para os atalhos funcionarem com o jogo em foco: Ajustes do Sistema → Privacidade e Segurança → **Acessibilidade** → ative **Respawn** (o app mostra um botão que abre essa tela).

> **Atualizando de uma versão anterior?** Instale por cima. No Mac, rode de novo o comando do Terminal acima e, se os atalhos ou a transmissão pararem de funcionar, desative e ative o Respawn de novo nas telas de Acessibilidade e Gravação de Tela.
> Todo mundo da sala deve usar a mesma versão: quem estiver na 1.0 aparece sempre no Squad 1.

## Como usar
1. Um de vocês clica em **Gerar**, copia o código da sala e manda para a galera. Todo mundo entra com o **mesmo código**.
2. Clique em um canal de voz (**Squad 1**, **Squad 2** ou **Squad 3**) para entrar. Clique em outro para trocar — dá para dividir a galera em times.
3. **📷** liga a câmera. **🖥️** abre a lista de janelas e telas: escolha a janela do jogo, a resolução (720p/1080p), a fluidez (30/60 fps) e se quer mandar o som.
4. A transmissão de alguém aparece em destaque automaticamente. Clique em **🎬 Cinema** para a transmissão ocupar a janela toda (Esc sai), ou dê dois cliques para tela cheia. Use **📌** para fixar qualquer vídeo no destaque.
   - O selo no canto da transmissão mostra a qualidade que está chegando de verdade (ex.: `1080p · 30 fps · 5,2 Mbps`) e avisa se a internet ou o processador de quem transmite está no limite.
5. Passe o mouse sobre o vídeo de um amigo para ajustar **o volume dele**.
6. **⤢** esconde o chat e deixa os vídeos grandes. O botão **GG** manda um GG no chat 😄
7. **⚙️** (ao lado do seu nome) abre as configurações.

## Configurações (⚙️)
- **Voz e vídeo:** escolha microfone, saída de som e câmera; volume do microfone e da galera; **detecção de voz** (com sensibilidade automática ou manual e um medidor ao vivo) ou **apertar para falar**; supressão de ruído, cancelamento de eco e ganho automático; e **Testar microfone** para ouvir como você chega para a galera.
- **Atalhos:** **apertar para falar**, **mutar** e **ensurdecer**, com qualquer tecla ou com os botões laterais do mouse. Funcionam **mesmo com o jogo em foco**.
- **Sons e avisos:** sons quando alguém entra ou sai do seu canal, ao mutar e em mensagens; aviso do sistema para mensagens novas; menções ao seu nick ficam destacadas em amarelo.
- **App:** ao fechar a janela, o Respawn continua rodando **perto do relógio** (a voz não cai). Pelo ícone dá para abrir, mutar, ensurdecer ou fechar de vez. Também dá para abrir o Respawn junto com o computador e entrar sozinho na última sala.

### Bom saber
- Quem cria a sala não é "dono": se a pessoa sair, a sala continua e outra pessoa assume sozinha.
- Com mais gente, quem transmite envia uma cópia para cada amigo. Por isso a qualidade se ajusta sozinha para não travar a internet de quem transmite. Em internet fraca, prefira **720p**.
- Serviços com proteção contra cópia (Netflix, Prime Video…) podem aparecer com tela preta para quem assiste.
- No Windows, se um jogo for aberto **como administrador**, os atalhos só funcionam dentro dele se o Respawn também for aberto como administrador (o Discord tem a mesma limitação).
- Para trocar de sala, clique em **Sair** ao lado do código da sala.

## Para desenvolver
```
npm install
npm start
```
Os componentes de som ficam em `native/win` (C++, WASAPI process loopback) e `native/mac` (Swift, ScreenCaptureKit). Eles são compilados pelo GitHub Actions. Cada atualização na `main` publica a versão do `package.json` em Releases.

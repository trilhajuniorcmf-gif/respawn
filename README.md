# 🎮 Respawn

Voz, câmera, chat e transmissão de tela **com o som da janela** para jogar com a galera — no estilo do Discord: servidores, canais de texto e de voz, **até 15 pessoas por canal de voz** e 25 por servidor.

- **Windows 11** e **macOS 13 (Ventura) ou mais novo**
- A conexão é direta entre os computadores (WebRTC). Não existe servidor guardando mensagens: o servidor público gratuito do PeerJS só é usado para a galera se encontrar.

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

### Atualizações
A partir da **2.2**, o Respawn atualiza sozinho: quando sai uma versão nova, aparece um aviso no app (e um **⬇** verde na barra da esquerda). É só clicar em **Atualizar agora**: ele baixa, instala e abre de novo em menos de um minuto. Também dá para procurar em **⚙️ → App → Procurar atualizações**.

- **Vindo da 2.1 ou antes:** baixe a 2.2 em Releases uma última vez e instale por cima. Depois disso não precisa mais.
- **No Mac**, para atualizar pelo app o Respawn precisa estar na pasta **Aplicativos**, e o comando do Terminal acima precisa ter sido rodado uma vez. Depois de cada atualização, se a transmissão ou os atalhos pararem, desative e ative o Respawn de novo em **Gravação de Tela e Áudio do Sistema** e **Acessibilidade** (o Mac pede isso porque o app não tem certificado pago da Apple).
- Só dá para ter **um Respawn aberto por vez**. Se você abrir de novo, ele avisa e traz a janela que já estava aberta.

## Como usar
1. Na barra da esquerda, clique em **＋** para **criar um servidor** (nome e canais prontos) ou **entrar** com o código que um amigo mandou. Clique com o botão direito no ícone do servidor para copiar o convite, renomear, criar canais ou sair. O botão **👤 Convidar** no topo também copia o código.
2. **Canais de texto (#):** chat com **responder**, **reações**, **editar** (↑ edita a última), **apagar**, **@menções** (com sugestões), emojis, formatação (`**negrito**`, `*itálico*`, `~~riscado~~`, `` `código` ``, `||spoiler||`), **imagens e arquivos de até 25 MB** (arrastar, colar ou 📎), prévias de links e aviso de "digitando…". Canais com mensagem nova ficam em branco e menções mostram um contador vermelho.
3. **Canais de voz (🔊):** clique para entrar, até 15 pessoas (dá para mudar o limite na ⚙ do canal). Quem fala ganha o contorno colorido. **Dá para olhar outro servidor sem sair da chamada:** clique nele na barra da esquerda e a voz continua. O servidor da chamada fica com 🔊 e mostra quantas mensagens novas chegaram nele; o painel de voz embaixo mostra onde você está e leva de volta. Entrar na voz do outro servidor tira você da chamada anterior.
4. **Volume de cada pessoa:** clique no nome de alguém (na lista de membros ou no canal de voz) para ajustar o **volume da voz de 0 a 200%**, **silenciar só para você** e ajustar o **volume da transmissão** separadamente, **de 0 a 500%** (200% já soa o dobro; acima disso o app comprime o som para ficar mais alto sem estourar). Os controles também aparecem ao passar o mouse sobre o vídeo. No **modo cinema** e na **tela cheia**, quem está com a webcam ligada aparece em **miniatura por cima da transmissão**, como no Discord: arraste as câmeras para qualquer canto, use **⤢** para mudar o tamanho e **👥** para esconder ou mostrar.
5. **Transmissão (Go Live):** **🖥️** escolhe a janela ou a tela, para que otimizar (**🎮 Jogos e filmes** = fluidez, **⚖️ Equilíbrio**, **📝 Texto e código** = nitidez), a resolução (720p, 1080p, 1440p ou a original, até 4K), 30 ou 60 fps e o som. Em **Avançado** dá para escolher o codec (o automático usa o H.264, mais leve e fluido, e o VP9 para texto) e um limite de envio para a transmissão não dar lag no jogo. Durante a transmissão, **⚙ Qualidade** muda tudo isso sem parar, e quem assiste pode pedir **720p ou 480p** se a internet dela for fraca. Se o seu processador não der conta, o app troca sozinho para o H.264. Os amigos veem uma prévia com **AO VIVO** e clicam em **▶ Assistir transmissão** — quem não assiste não gasta internet. Quem transmite vê quantos estão assistindo. O som da transmissão vai separado da sua voz, então cada um ajusta os dois do jeito que quiser.
6. **🎬 Cinema** deixa a transmissão na janela toda (Esc sai); dois cliques põem em tela cheia; **📌** fixa um vídeo no destaque.
7. **Perfil:** clique no seu nome embaixo à esquerda para escolher **status** (online, ausente, não perturbe), um **recado** ("farmando…") e, nas configurações, sua **foto** e cor. O app fica **ausente** sozinho quando você para de mexer no computador. No modo **não perturbe** os avisos ficam em silêncio.
8. **Overlay no jogo:** quando o jogo está na frente, um painel pequeno mostra quem está na voz e quem está falando (e, se quiser, as mensagens novas). Liga e desliga em **⚙️ → App** ou pelo ícone perto do relógio.

## Configurações (⚙️)
- **Perfil:** nome, foto, cor e recado.
- **Voz e vídeo:** microfone, saída de som e câmera; volume; **detecção de voz** (automática ou manual, com medidor) ou **apertar para falar**; **supressão de ruído por IA** (tira teclado, ventilador e barulho de fundo), padrão ou desligada; cancelamento de eco; e **Testar microfone**.
- **Atalhos:** **apertar para falar**, **mutar** e **ensurdecer**, com qualquer tecla ou com os botões laterais do mouse. Funcionam **mesmo com o jogo em foco**.
- **Sons e avisos:** sons de entrar/sair, mutar, mensagens e "entrou ao vivo"; avisos do sistema.
- **Aparência:** modo compacto, tamanho da letra, lista de membros e prévias de links.
- **App:** ao fechar a janela, o Respawn continua rodando **perto do relógio** (a voz não cai); abrir junto com o computador; overlay no jogo.

### Bom saber
- **Sem servidor central:** as mensagens ficam guardadas no computador de cada um e são trocadas entre quem está online. Quem entra depois recebe o histórico de quem estiver conectado; se ninguém que tem uma mensagem estiver online, ela chega quando essa pessoa voltar. Imagens e arquivos são baixados de quem os tem.
- O app fica conectado a **um servidor por vez** (clicar em outro servidor troca a conexão).
- Na voz, cada pessoa manda o próprio som direto para cada amigo. Com 15 pessoas isso dá uns 1–2 Mbps de envio — tranquilo para a maioria das internets, mas com muita gente prefira transmitir em **720p**.
- Ninguém é "dono": se quem criou o servidor sair, ele continua funcionando.
- Prévias de links funcionam no app (no navegador, só imagens).
- Jogos em **tela cheia exclusiva** escondem o overlay; use **janela sem bordas** se quiser vê-lo.
- Serviços com proteção contra cópia (Netflix, Prime Video…) podem aparecer com tela preta para quem assiste.
- No Windows, se um jogo for aberto **como administrador**, os atalhos só funcionam dentro dele se o Respawn também for aberto como administrador (o Discord tem a mesma limitação).

## Para desenvolver
```
npm install
npm start
```
A supressão de ruído por IA usa o RNNoise (`app/vendor`, licença MIT). Os componentes de som ficam em `native/win` (C++, WASAPI process loopback) e `native/mac` (Swift, ScreenCaptureKit). Eles são compilados pelo GitHub Actions. Cada atualização na `main` publica a versão do `package.json` em Releases.

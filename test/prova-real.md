# Prova com o Claude Code de verdade

22/12/2026. Claude Code 2.1.356 (modelo Haiku 5.5), Node 22.23.3, Linux 6.12, Chromium sem janela.
Projeto temporário com espaço no nome, dentro de um repositório Git novo. O Claude rodou em `tmux`; o
estado do painel foi lido do fluxo ao vivo (`/ao-vivo`) e da página. Os cliques foram feitos na página.

**Não testados: Windows, macOS, Firefox, Safari e leitor de tela.**

Este registro é da versão anterior às correções finais. Mudaram depois, e ainda não foram vistos com o
Claude de verdade: o texto "Pediu permissão" (aqui, "Esperando você"), a contagem do topo, a regra do aviso
"Mande uma mensagem" e o campo `etapa=` na linha PEDIDO.

Nos trechos abaixo, `<painel>` é a pasta deste projeto. As linhas com horário resumem o fluxo ao vivo.

| Item | Resultado |
| --- | --- |
| 1. Agente que chama outro | passou |
| 2. Aprovar com e sem o Monitor | passou |
| 3. Permissão pedida e negada | passou |
| 4. Painel fechado e reaberto | passou, com 1 aviso não bloqueante se a mensagem sai em menos de cerca de 1 s |
| 5. Texto secreto fora de `forge/` | passou |
| Permissão **aprovada** | **falhou**: fica vermelho até o comando terminar |
| a. Queda (SIGKILL) | 3 avisos na 1ª mensagem, 0 na 2ª |
| b. Painel suspenso (SIGSTOP) | cerca de 8 s a mais por mensagem, sem travar |
| c. Até quando fica vermelho ao negar | principal: na hora; subagente: até o próximo evento dele (0,9 s aqui) |
| d. Ctrl+C durante a permissão | passou |
| e. Dois Claudes no mesmo projeto | passou |
| f. Agente em segundo plano | passou |
| g. Prazo do Monitor | passou com prazo de 20 s; o de 30 min não foi esperado até o fim |

## 1. Agente que chama outro

`configurar` alterou `.gitignore` e `.claude/settings.local.json` (só o `pendentes`). Com `abrir`,
entraram 11 hooks HTTP. Pedido: um agente que lê um arquivo e chama outro, que roda `sleep 15`.

```
$ node "<painel>/bin/forge.mjs" configurar
$ node "<painel>/bin/forge.mjs" abrir
21:19:02 trabalhando    | A pai=principal trabalhando
21:19:05 segundo_plano  | A pai=principal trabalhando "Chamando agente" | B pai=A trabalhando
21:19:07 segundo_plano  | A concluido                                   | B pai=A trabalhando "Rodando comando"
21:19:22 segundo_plano  | A trabalhando (trechos w e w)                 | B concluido
21:19:26 concluido      | A concluido                                   | B concluido
```

Os dois acesos ao mesmo tempo, pai certo, linha do tempo e conclusão na página. Nesta versão os
subagentes nascem em segundo plano (caso f): A encerra a vez enquanto B trabalha e volta quando B
acaba. Com `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1`, A ficou "esperando subagente" enquanto B
trabalhava, também com o pai certo.

## 2. Aprovar com e sem o Monitor

- **Com `ouvir` no Monitor, Claude ocioso:** clique em Aprovar às 21:19:54,6; o Claude voltou a
  trabalhar às 21:19:55,3 e respondeu às 21:19:56,5, sem mensagem.
  Recebido: `PEDIDO aprovar feature=f-82df7cad "Relatorio de ocupacao"`.
- **Criar pela tela, com aspas e acento no título:** também acordou o Claude, em uma linha só.
- **Sem Monitor:** depois do clique, o Claude ficou parado por 6 s e a tela mostrou "Mande uma
  mensagem no Claude para continuar". Na mensagem seguinte o Claude citou
  `PEDIDO aprovar feature=f-b3ce387d "Lista de limpeza"`, e o aviso saiu da tela.

```
$ node "<painel>/bin/forge.mjs" ouvir          (rodado pelo Monitor)
21:19:54.695 concluido    fila: Relatorio de ocupacao=andamento    (clique em Aprovar)
21:19:55.310 trabalhando                                           (acordou sem mensagem)
21:20:20.069 concluido    fila: Lista de limpeza=andamento         (clique, sem Monitor)
21:20:28.649 trabalhando                                           (só depois da mensagem)
```

## 3. Permissão (casos c e d)

Claude iniciado com `--permission-mode default`; comando que cria um arquivo pelo Bash.

| Ação | Vermelho saiu | Arquivo criado |
| --- | --- | --- |
| Negar com "No", agente principal | menos de 0,1 s depois (`Interrupt`, `permission_denied`) | não |
| Negar com "No", subagente | 0,9 s depois, no `SubagentStop` | não |
| Ctrl+C uma vez | não saiu: o Claude pede "ctrl+c again to cancel" e a pergunta continua | não |
| Ctrl+C duas vezes, agente principal | menos de 0,1 s depois do segundo | não |
| Ctrl+C duas vezes, subagente | 0,7 s depois, no `SubagentStop` | não |
| **Aprovar um comando de 12 s** | **12,1 s depois, quando o comando terminou** | sim |

```
$ echo ... > criado2.txt                      $ sleep 12; echo ... > criado7.txt
21:21:00.455 PermissionRequest Bash           21:22:30.241 PermissionRequest Bash
21:21:03.726 Interrupt permission_denied      21:22:44.433 PostToolUse Bash
```

**Um só Ctrl+C não cancela.** Na primeira tentativa, a pergunta continuou aberta depois do Ctrl+C, e o Enter
da mensagem seguinte **aprovou o comando**, que rodou:

```
$ echo ... > criado3.txt
21:21:20.087 PermissionRequest Bash
21:21:27.023 PostToolUse Bash
```

Para negar, escolha "No" ou aperte Ctrl+C duas vezes antes de escrever outra coisa.

**Defeito:** depois de aprovar, a página continuou em "Esperando você" com o comando já rodando. Não
chegou nenhum evento entre o `PermissionRequest` e o `PostToolUse`.

Subagente negado: não há aviso próprio da negação. Se ele seguir pensando sem usar ferramenta, o
vermelho deve durar até o próximo evento (não exercitado). Ele termina como "Concluído" na tela.

O pedido de permissão para o próprio Monitor também deixou a tela vermelha. Uma sessão em modo
automático criou um arquivo sem perguntar e sem ficar vermelha.

## 4. Painel fechado e reaberto

Fechado com SIGINT, o mesmo sinal do Ctrl+C. Mensagem usada: ler um arquivo e responder uma palavra.
Com o painel aberto, ela leva de 1,9 a 2,2 s.

| Mensagem enviada depois de fechar | Tempo | Avisos |
| --- | --- | --- |
| cerca de 0,6 s (2 vezes) | 2,2 s | 1 em cada: `UserPromptSubmit hook failed` (ECONNREFUSED) |
| 1,1 s, 1,6 s e 2,6 s | 1,9 s | 0 |
| segunda mensagem | 2,1 s | 0 |

A resposta saiu em todas. Os hooks HTTP já estavam fora do arquivo; o provável é que o Claude leve um
instante para reler a configuração. A página mostrou "Painel desconectado". Ao reabrir, ela
reconectou sozinha com os agentes anteriores, e os eventos voltaram a chegar.

```
$ kill -INT <pid do painel>          (mensagem cerca de 0,6 s depois)
21:23:24.550 UserPromptSubmit  the request failed (ECONNREFUSED)
$ node "<painel>/bin/forge.mjs" abrir
21:23:33.646 CONEXAO 200
```

**a. SIGKILL:** os 11 hooks HTTP ficaram no arquivo. 1ª mensagem: 3 avisos (`UserPromptSubmit`,
`PreToolUse`, `PostToolUse`), 2,2 s, e o `pendentes` tirou os hooks. 2ª e 3ª: 0 avisos. Uma primeira
mensagem com mais ações pode mostrar mais avisos. `abrir` voltou a funcionar em seguida.

```
$ kill -KILL <pid do painel>
21:24:30.318 UserPromptSubmit  the request failed (ECONNREFUSED)
21:24:31.297 PreToolUse:Read   the request failed (ECONNREFUSED)
21:24:31.332 PostToolUse:Read  the request failed (ECONNREFUSED)
```

**b. SIGSTOP:** 10,0 s e 9,8 s por mensagem (contra 1,9 s), com 4 hooks cancelados em 2 s cada e 1
aviso na tela. Repete a cada mensagem, porque o processo ainda existe. `abrir` avisou que o painel não
responde. Com SIGCONT voltou ao normal, e os eventos represados entraram com a hora da retomada.

```
$ kill -STOP <pid do painel>
21:24:53.039 hook_cancelled UserPromptSubmit
21:24:55.921 hook_cancelled PreToolUse:Read
21:24:57.957 hook_cancelled PostToolUse:Read
```

## 5. Texto secreto

O texto `ZEBRA-ROXA-4471` foi usado em mensagens e em comandos.

```
$ grep -rn "ZEBRA-ROXA-4471" forge/
(nenhum resultado, saída 1)
```

Controle: o texto aparece na transcrição que o próprio Claude guarda, então foi mesmo usado. Não
apareceu em nenhum dos 223 registros do fluxo ao vivo. A descrição curta dada a cada agente é guardada
(por exemplo, "Rodar comando com echo e sleep"); se o Claude puser um texto sensível nela, ele fica em
`eventos.jsonl`.

## Outros casos

- **e. Dois Claudes:** a tela mostrou "Agente principal 1" em vermelho e "Agente principal 2"
  trabalhando com dois subagentes, sem misturar. Um pedido com os dois abertos foi entregue a um só.
- **g. Monitor:** pedido "sem prazo", o Claude escolheu 30 min. Com prazo de 20 s, ele encerrou o
  `ouvir`, acordou o Claude ocioso e avisou que dá para ligar de novo.

```
21:25:34.267 1: esperando "Rodando comando"  | 2: trabalhando
21:26:03.629 1: esperando "Rodando comando"  | 2: concluido
21:26:49.910 1: concluido                    | 2: trabalhando     (fim do prazo do Monitor)
```

- **Observação:** com o agente principal em segundo plano e dois subagentes ativos, o topo da página
  diz "0 de 1 trabalhando", porque conta só agentes principais em primeiro plano. Corrigido depois.

## Não exercitado

Windows, macOS, Firefox, Safari, leitor de tela, extensões de editor e aplicativo; pergunta do Claude
com opções (`AskUserQuestion`); Esc na permissão; Monitor até o fim dos 30 min; e o efeito de
`allowedHttpHookUrls`, `sandbox.network.allowedDomains`, `disableAllHooks` e `allowManagedHooksOnly`,
conferido só na documentação dos hooks.

## Testes automáticos

`node --test`, depois das correções finais: 304 testes, 304 passaram.

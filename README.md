# Flame Forge

Uma tela que mostra, ao vivo, o que o Claude Code está fazendo no seu projeto. Nela você também
monta a fila de features, muda a ordem e responde quando o agente pede uma aprovação.

O painel não cria nada sozinho e não decide por você. Quem cria e decide é você, com o seu agente.

## O que dá para ver e fazer

- **Agentes:** quem está trabalhando, quem chamou quem, quem já terminou.
- **Vermelho:** alguém está esperando você. "Pediu permissão" se responde no Claude; "Esperando você" é
  uma pergunta.
- **Fila:** crie uma feature, suba ou desça na ordem.
- **Aprovar ou Ajustar:** aparece quando o agente pede a sua resposta sobre um plano ou uma entrega.
- **Filtro por feature:** com mais de uma feature começada, aparece no topo um círculo para cada uma. A borda gira
  em azul quando há agente trabalhando nela e em vermelho quando ela espera você; em verde, está pronta. Clique para
  ver só os agentes e o tempo dessa feature, e clique de novo para voltar a ver todas.
- **Linha do tempo:** quanto cada agente trabalhou e quanto esperou. A primeira faixa é o agente principal, com o
  nome da feature em que ele trabalha ("+1" quando já tratou de outra); em vermelho, o tempo em que ele esperou
  você, com o total embaixo do nome. Uma espera longa aparece encurtada,
  com dois riscos; passe o mouse para ver a duração verdadeira.

As permissões do Claude (rodar um comando, mudar um arquivo) você responde no próprio Claude. O
painel só avisa.

## Como usar

Você precisa do Node 20 ou mais novo e do Claude Code. Troque `<painel>` pela pasta deste projeto.
Se o caminho tiver espaço, as aspas são obrigatórias; deixe-as sempre.

Os comandos são digitados no terminal, dentro da pasta do **seu** projeto. Para abrir o terminal ali:

- **Windows:** abra a pasta no Explorador, clique com o botão direito e escolha "Abrir no Terminal".
- **macOS:** abra o aplicativo Terminal, digite `cd ` (com espaço no fim), arraste a pasta para a janela
  e aperte Enter.
- **Linux:** clique com o botão direito na pasta e escolha "Abrir no terminal".

1. Uma vez por projeto:

   ```
   node "<painel>/bin/forge.mjs" configurar
   ```

2. Sempre que quiser ver a tela:

   ```
   node "<painel>/bin/forge.mjs" abrir
   ```

   Abra no navegador o endereço que aparecer. Ele tem um código de acesso: não compartilhe.

3. Use o Claude Code normalmente, na mesma pasta. Os agentes aparecem sozinhos.

### Peça ao Claude para usar a fila

Por enquanto o Claude não usa a fila nem pede aprovação sozinho. Copie esta mensagem para ele, trocando
`<painel>` pela pasta deste projeto:

```
Trabalhe pela fila do painel. O comando é: node "<painel>/bin/forge.mjs"
Rode sem argumentos para ver a ajuda, e com "fila" para ver as features. Pegue a primeira que está
na fila (o menor número em "prioridade").
Antes de construir, escreva o plano aqui, declare se ela consulta ou altera dados ("dados <id> consulta"
ou "dados <id> altera"), rode "pedir <id> plano" e espere a minha resposta. Atualize cada etapa com
"etapa <id> <etapa> <valor>". No fim, rode "pedir <id> entrega" e espere de novo.
Uma linha que começa com PEDIDO avisa que cliquei no painel. O clique já está registrado, mas não é uma
mensagem minha: conte o que chegou, pergunte se pode seguir e espere o meu ok aqui na conversa. Com o ok, não
rode "resposta" de novo. Se eu disser algo diferente do clique, rode "pedir" outra vez e registre o que eu disse.
Se eu responder só aqui na conversa, registre com "resposta <id> aprovar -" ou "resposta <id> ajustar -" e
mande o que eu disse assim, com aspas simples em 'FIM':
node "<painel>/bin/forge.mjs" resposta <id> aprovar - <<'FIM'
o que eu disse
FIM
Nunca registre uma resposta que eu não dei.
```

O painel mostra o pedido; o plano em si você lê na conversa. Responda no painel ou na conversa, onde
preferir: as duas respostas ficam registradas em `forge/decisoes.md`. Se responder no painel, o Claude conta o
que chegou e pede um ok curto na conversa antes de seguir.

Para fechar, aperte `Ctrl+C` no terminal do painel. O Claude continua funcionando sem ele, e o
histórico volta quando você abrir de novo. O que o Claude fizer com o painel fechado não aparece
depois.

### Quando a sua resposta chega ao Claude

- Se o agente estiver ouvindo o painel, o clique o acorda: ele conta o que chegou e espera o seu ok na
  conversa para seguir.
- Se não estiver, e nenhum agente estiver trabalhando, a tela mostra "Mande uma mensagem no Claude para
  continuar". Qualquer mensagem serve: o que você fez no painel vai junto. O aviso só sai quando um
  Claude lê ou volta a trabalhar.
- O aviso também aparece quando só há subagentes trabalhando em segundo plano. A conversa principal está
  parada, e é ela que lê os seus pedidos.

Para o agente ouvir, peça a ele: "use o Monitor para rodar `node "<painel>/bin/forge.mjs" ouvir`".
O Monitor é uma ferramenta do Claude que deixa um comando rodando e avisa quando sai algo novo. Ele tem
prazo. Quando acaba, o Claude é avisado e pode ligar de novo.

## O que fica guardado

Quase tudo fica no seu projeto, na pasta `forge/`. O Git é o programa que guarda as versões do projeto
e as envia para outros lugares, como o GitHub.

| Arquivo | O que tem | Vai para o Git? |
| --- | --- | --- |
| `fila.json` | títulos das features, ordem, etapas, se consulta ou altera dados, horários | **Sim**, se você enviar |
| `decisoes.md` | o que você aprovou ou mandou ajustar, quando, por onde e com que comentário; o relato do Revisor | **Sim**, se você enviar |
| `pedidos.jsonl` | o que você criou, ordenou, aprovou ou mandou ajustar, com título e horário | Não |
| `eventos.jsonl` | o histórico dos agentes (veja abaixo) | Não |
| `.painel.json` | porta, códigos de acesso e número do processo | Não |

O `decisoes.md` é para ler e pode ser editado: o painel só acrescenta no fim. Cada decisão é uma linha,
com o comentário recuado embaixo:

```
- 2026-12-23 14:05 · Relatório de ocupação (f-1a2b3c4d) · plano: aprovado · só consulta · pelo chat
      Pode seguir, mas mostre também o mês anterior.
```

Fora da pasta `forge/`, o `.claude/settings.local.json` guarda os avisos do Claude para o painel, com um
dos códigos de acesso enquanto o painel está aberto. Ele também não vai para o Git. O navegador guarda um cookie de
acesso e os itens que você dispensou.

De cada ação do Claude, o histórico guarda: horário, tipo do aviso, identificador da conversa e do
agente, tipo do agente, nome da ferramenta, **nome** do arquivo (sem a pasta), a **descrição curta**
que o Claude dá ao chamar um agente, o identificador da feature citada (como `f-1a2b3c4d`), se a resposta terminou em pergunta, se ficou algo em segundo
plano e o motivo de uma interrupção. Acima de 5 MB, a metade mais antiga é apagada.

**Não fica guardado:** o texto da conversa, os comandos e o conteúdo dos arquivos, a não ser o que o
Claude registrar como comentário ou relato no `decisoes.md`. O Claude Code manda esses dados no aviso, o
painel os recebe na sua máquina, tira só o que está na lista acima e descarta o resto.

Atenção aos textos livres, que são guardados como foram escritos: o título da feature, o comentário da
resposta, o relato do Revisor, a descrição curta do agente e o nome do arquivo. Não ponha senha nem dado
de hóspede em nenhum deles. O título, o comentário e o relato vão para o Git. A descrição e o relato são
escritos pelo Claude e podem citar o assunto da tarefa.

## Quem consegue abrir

O painel atende só na própria máquina (`127.0.0.1`) e pede o código de acesso. Outro computador da
rede não abre. A página busca a fonte das letras no Google; sem internet, usa a fonte do sistema.

---

# Detalhes técnicos

## Comandos

`node "<painel>/bin/forge.mjs" <comando> [--projeto "<pasta>"]`. Sem `--projeto`, vale a pasta atual.

| Comando | O que faz |
| --- | --- |
| `abrir` | liga o painel e mostra o endereço |
| `configurar` | liga o projeto ao painel |
| `criar <titulo>` | põe uma feature na fila |
| `etapa <id> <etapa> <valor>` | etapa: `plano`, `construcao`, `teste`, `revisao` ou `entrega`; valor: `pendente`, `andamento` ou `concluida` |
| `dados <id> <consulta\|altera>` | diz se a feature só consulta ou altera dados; sem isso o plano não pode ser aprovado. Passar de `consulta` para `altera` depois do plano aprovado pede a aprovação de novo; se a feature já estava pronta, as outras etapas voltam para `pendente` |
| `pedir <id> <plano\|entrega>` | pede a aprovação do gestor; uma feature pronta volta para andamento |
| `resposta <id> <aprovar\|ajustar> [comentario]` | registra o que o gestor respondeu na conversa: muda a fila, vai para o `decisoes.md` e não gera pedido. Com `-` no lugar do comentário, lê da entrada |
| `relato <id> <texto>` | acrescenta o relato do Revisor ao `decisoes.md`. Com `-` no lugar do texto, lê da entrada |
| `fila` | mostra a fila em JSON |
| `ouvir` | mostra cada pedido novo, sem encerrar |
| `pendentes` | mostra os pedidos novos e sai |

Comentário e relato têm até 4.000 caracteres e podem ter várias linhas. Mande o texto pela entrada, com `-`
no lugar dele e `'FIM'` entre aspas simples:

```
node "<painel>/bin/forge.mjs" relato <id> - <<'FIM'
O filtro de `src/reservas.mjs` funciona. Faltou testar "sem reservas".
FIM
```

Assim o texto chega como foi escrito. Entre aspas duplas, o terminal **executa** o que estiver entre crases
ou em `$(...)`; passe o texto direto no comando só se ele for curto e não tiver esses sinais.

Se o `decisoes.md` não puder ser gravado, a resposta não vale e a fila fica como estava.

Cada pedido sai em uma linha. Aprovar e ajustar dizem a etapa respondida:

```
PEDIDO criar feature=f-1a2b3c4d "Relatório de ocupação"
PEDIDO aprovar feature=f-1a2b3c4d etapa=plano "Relatório de ocupação"
```

`ouvir` e `pendentes` entregam cada pedido uma vez. Com dois Claudes no mesmo projeto, só um recebe.

## O que muda no seu projeto

- **`.gitignore`:** ganha quatro linhas no fim (`.claude/settings.local.json`,
  `forge/eventos.jsonl`, `forge/pedidos.jsonl` e `forge/.*`). `abrir` e `configurar` fazem isso.
- **`.claude/settings.local.json`:** o que já era seu fica. `configurar` acrescenta um hook de comando
  (`pendentes`), que roda antes de cada mensagem sua. Com o painel aberto entram também hooks HTTP em
  11 eventos, com um código no cabeçalho `x-forge`; ao fechar, eles saem.

O hook guarda o caminho do Node, desta pasta e do seu projeto. Se algum deles mudar de lugar, rode
`configurar` de novo.

Não há comando para desfazer. Feche o painel e apague de `.claude/settings.local.json` o hook que cita
`bin/forge.mjs` e, se sobrar algum, os que têm `x-forge`. Se quiser, apague também a pasta `forge/`
e, no `.gitignore`, só as linhas que o painel acrescentou: alguma das quatro pode já ter sido sua.

## "O código não foi gravado" (erro `CODIGO_EXPOSTO`)

O Git aceitaria um arquivo com código de acesso, então o painel não grava o código nele. A mensagem
diz o arquivo e o motivo:

- **"o Git já o acompanha":** rode `git rm --cached <arquivo>`. O arquivo continua na sua máquina.
- **"o Git o aceitaria":** procure no `.gitignore` uma regra com `!` que traga o arquivo de volta, ou
  um link no caminho, e corrija.
- **"o Git não soube dizer":** o texto entre parênteses é a resposta do Git. Rode `git status` na pasta do
  projeto, resolva o que ele apontar e tente de novo.

Depois rode `configurar` de novo. Se o arquivo for `.claude/settings.local.json`, `abrir` ainda
mostra a fila, mas não os agentes ao vivo. Se for `forge/.painel.json`, o painel não abre.

Se o código já foi enviado a um repositório, feche o painel, apague `forge/.painel.json` e abra de
novo: os códigos são refeitos.

## O painel recusou uma pasta ou um link

Um projeto que veio de fora pode ter sido preparado para gravar em outro lugar da sua máquina ou executar
programas. Nestes casos o painel para antes de gravar. Se não foi você quem criou o que a mensagem aponta,
confira de onde veio o projeto antes de continuar.

| Mensagem | O que fazer |
| --- | --- |
| `forge`, um arquivo dela ou o `.gitignore` "é um link" | apague o link e ponha uma pasta ou um arquivo de verdade no lugar |
| `.claude/settings.local.json` "é um link para fora do projeto" | troque por um arquivo de verdade; link para dentro do projeto continua valendo |
| a pasta "tem o formato interno do Git" | tire a pasta `forge` ou a que a mensagem citar; ela não é uma pasta comum |

## Outros avisos

- **"Falta ligar o Claude Code ao painel":** rode `configurar` uma vez neste projeto.
- **"Outro programa está alterando o .claude/settings.local.json":** nada foi gravado nele. Feche o arquivo
  no editor e tente de novo.
- **"O arquivo da fila está danificado":** desfaça a última mudança em `forge/fila.json` ou renomeie o
  arquivo para começar uma fila nova. O painel não altera o arquivo.
- **"Tela desatualizada":** a página não conseguiu mostrar o que recebeu. Recarregue.

## Os agentes não aparecem

Confira se o painel está aberto, se o Claude está na mesma pasta e se você aceitou confiar na pasta.
Depois, estas configurações do Claude Code
([documentação dos hooks](https://code.claude.com/docs/en/hooks)):

| Configuração | Efeito | O que fazer |
| --- | --- | --- |
| `allowedHttpHookUrls` | quando existe, só rodam hooks HTTP para os endereços da lista | inclua `http://127.0.0.1:<porta>/hook` |
| `sandbox.network.allowedDomains` | com o sandbox do Bash ligado, o endereço do hook precisa estar na lista | inclua `127.0.0.1` |
| `disableAllHooks` | `true` desliga todos os hooks, inclusive o `pendentes` | tire ou use `false` |
| `allowManagedHooksOnly` | definida pelo administrador, bloqueia os hooks do projeto | fale com o administrador |

## Limites conhecidos

- **O vermelho pode demorar a sair.** O Claude Code não avisa quando você aprova uma permissão. O
  painel segue em "Pediu permissão" até o comando aprovado terminar, e esse tempo entra em "esperou você".
- **Permissão pedida por um subagente.** A espera aparece na linha dele, e não no total do agente principal.
- **Permissão negada a um subagente.** Ele termina como "Concluído", mesmo sem ter feito a tarefa.
- **Quem ficou esperando.** Uma sessão sem sinal por 12 horas é dada como encerrada. Ao abrir o painel,
  isso vale para quem não deu sinal nos últimos 10 minutos; se o Claude continuar, ela volta.
- **Agente fora do filtro.** O painel sabe a feature pelo identificador que o Claude cita no comando ou ao chamar o
  agente. O que ele fez antes de citar uma, e o histórico de versões anteriores, só aparece em "Todas".
- **Mapa e linha do tempo.** Mostram o agente principal e até 18 subagentes, ou mais se houver
  mais ativos. "Mais N" diz quantos ficaram de fora.
- **Mensagem logo após fechar o painel.** Em menos de cerca de 1 segundo, o Claude pode mostrar um
  aviso `hook failed`. Ele não impede a resposta.
- **Painel derrubado à força.** A primeira mensagem seguinte mostra avisos `hook failed`; depois dela
  os hooks são retirados e os avisos param.
- **Painel travado.** Cada aviso espera até 2 segundos, e o Claude fica mais lento até o painel voltar
  ou ser encerrado.

## O que foi testado

Linux, com Claude Code 2.1.356, Node 22 e Chromium. O registro está em
[`test/prova-real.md`](test/prova-real.md). **Não testados:** Windows, macOS, Firefox, Safari e leitor
de tela.

## Desenvolvimento

Sem dependências. `node --test` roda os testes. `node demo/demo.mjs` abre a tela com dados de mentira, com um
aviso no topo e no título da aba.

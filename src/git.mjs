// As perguntas ao Git sobre os arquivos locais do painel. Sem shell. O projeto pode vir de fora, e
// a configuração do repositório dele pode mandar o Git executar programas: aqui isso fica desligado.
import { execFile } from 'node:child_process';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const executar = promisify(execFile);
// No Windows o `git` é procurado primeiro na pasta atual: que seja a nossa, nunca a do projeto.
const AQUI = fileURLToPath(new URL('.', import.meta.url));
const PRAZO = 5000;
const FECHADO = [
  '--no-pager', // core.pager e pager.<comando>
  '-c', 'core.fsmonitor=false', // roda ao ler o índice
  '-c', 'safe.bareRepository=explicit', // uma pasta comum com o formato interno do Git
];
const AMBIENTE = {
  LC_ALL: 'C', // em inglês: é pelo texto que se reconhece uma pasta fora de repositório
  // Num clone parcial, um objeto que falta faria o Git chamar remote.*.uploadpack ou o ssh. O
  // segundo vale para versões antigas, que não conhecem o primeiro.
  GIT_NO_LAZY_FETCH: '1',
  GIT_ALLOW_PROTOCOL: 'none',
};

const git = (pasta, ...args) => executar('git', [...FECHADO, '-C', path.resolve(pasta), ...args],
  { cwd: AQUI, timeout: PRAZO, env: { ...process.env, ...AMBIENTE } });

// Arquivos que o Git já acompanha. Sem Git ou fora de um repositório: nenhum.
export async function rastreados(dir, arquivos) {
  try {
    const { stdout } = await git(dir, 'ls-files', '-z', '--', ...arquivos);
    return stdout.split('\0').filter(Boolean);
  } catch {
    return [];
  }
}

// Por que o arquivo não pode receber um código de acesso: o Git o aceitaria, ou não deu para
// saber. null = fica de fora, ou não há Git nem repositório. `arquivo` é o caminho real, sem links.
export async function exposicao(arquivo) {
  let pasta = path.dirname(arquivo);
  while (!await stat(pasta).catch(() => null)) pasta = path.dirname(pasta);
  const nome = `./${path.relative(pasta, arquivo).split(path.sep).join('/')}`;
  try {
    await git(pasta, 'check-ignore', '-q', '--', nome); // sai 0 só se ficar de fora
    return null;
  } catch (falha) {
    if (falha.code === 'ENOENT' || /^fatal: not a git repository/m.test(falha.stderr)) return null;
    if (falha.code !== 1) {
      const linha = falha.stderr?.trim().split('\n')[0];
      return `o Git não soube dizer se ele fica de fora (${linha || 'sem resposta'})`;
    }
    const acompanhado = await git(pasta, 'ls-files', '--error-unmatch', '--', nome)
      .then(() => true, () => false);
    return acompanhado ? 'o Git já o acompanha'
      : 'o Git o aceitaria (confira as regras "!" do .gitignore e os links no caminho)';
  }
}

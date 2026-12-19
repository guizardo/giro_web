// Contrato da API do Simulador Preço entre o giro_web e o MVC de cada loja.
// O MVC devolve { contrato, versao_exe } em totais.api (/simulador-cbs,
// /fornecedores-simples) e em api (/produto-cld). O contrato só sobe quando a
// resposta muda de um jeito que esta tela passa a depender; o MVC tem a mesma
// lista em Controllers.Giro.pas (SIMULADOR_CONTRATO). Subir os dois juntos.

export interface GiroApiSimulador {
  contrato:   number;
  versao_exe: string;
}

// O que cada contrato trouxe: aparece no aviso como "falta no MVC desta loja"
export const RECURSOS_CONTRATO: Record<number, string> = {
  1: 'simulador CBS/IBS 2027 e ajustador de preço',
  2: 'alíquotas base do banco (CBS 10,40% + IBS 0,10%)',
  3: 'composição do ICMS da venda (alíquota cheia, base reduzida e FCP)',
  4: 'Saldo ST de filial não optante do ROT ST',
  5: 'agendamento do envio de preços',
  6: 'crédito de ICMS presumido para produto sem nota de compra',
  7: 'filtro por fornecedor e fornecedor padrão do produto',
  8: 'saldo do impacto a recuperar com os preços ajustados',
};

export const CONTRATO_MINIMO = 7;

// O MVC da loja já tem o recurso do contrato n (para esconder o que ele não atende)
export const temRecursoApi = (api: GiroApiSimulador | null | undefined, n: number) => (api?.contrato ?? 0) >= n;

export interface StatusApiSimulador {
  ok:        boolean;
  contrato:  number;          // 0 = MVC anterior ao controle de versão
  versaoExe: string | null;
  faltando:  string[];        // recursos acima do contrato do MVC
}

export function statusApiSimulador(api: GiroApiSimulador | null | undefined): StatusApiSimulador {
  const contrato = api?.contrato ?? 0;
  const faltando = Object.keys(RECURSOS_CONTRATO).map(Number)
    // contrato 1 (o próprio simulador) já existe em qualquer MVC que responde a esta tela
    .filter(n => n > Math.max(contrato, 1) && n <= CONTRATO_MINIMO)
    .sort((a, b) => a - b)
    .map(n => RECURSOS_CONTRATO[n]);
  return { ok: contrato >= CONTRATO_MINIMO, contrato, versaoExe: api?.versao_exe || null, faltando };
}

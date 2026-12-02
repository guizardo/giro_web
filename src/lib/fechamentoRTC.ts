// Porta de MVC_LOGIDOC/uFechamentoRTC.pas (FecharNota): decompõe o valor total da
// nota (preço final) em base CBS/IBS, CBS, IBS-UF, IBS-Mun e ICMS, fechando exatamente
// no total. Mesmas regras do Delphi: aritmética em centavos (inteiros), arredondamento
// HALF_EVEN, alíquotas com 4 casas (partes por milhão), fase 1 exata e fase 2 com
// resíduo de até R$ 0,01 por tributo. Usado para recalcular a coluna "2027 no preço
// novo" do simulador com o mesmo resultado que o MVC daria.

export type CenarioICMS = 'base_icms' | 'fora_icms';

export interface ComposicaoNota {
  base:   number;
  cbs:    number;
  ibsUf:  number;
  ibsMun: number;
  ibs:    number;
  icms:   number;
}

const PPM = 1_000_000;
// Round do Delphi: meio vai para o par (banker's rounding)
function roundDelphi(x: number): number {
  const f = Math.floor(x), r = x - f;
  if (Math.abs(r - 0.5) < 1e-9) return f % 2 === 0 ? f : f + 1;
  return Math.round(x);
}
const percParaPPM = (perc: number) => roundDelphi(perc * 10000);

// N / D arredondado HALF_EVEN (D > 0, N >= 0)
function divHalfEven(n: number, d: number): number {
  let q = Math.floor(n / d);
  const r = n - q * d;
  if (2 * r > d || (2 * r === d && q % 2 === 1)) q += 1;
  return q;
}
const tributo = (baseC: number, aliqPPM: number) => divHalfEven(baseC * aliqPPM, PPM);
const dentroTolerancia = (tribC: number, baseC: number, aliqPPM: number) =>
  Math.abs(tribC * PPM - baseC * aliqPPM) <= PPM;

export function fecharNota(total: number, aliqCBS: number, aliqIBSUF: number, aliqIBSMun: number,
  aliqICMS: number, cenario: CenarioICMS): ComposicaoNota | null {
  const PC = roundDelphi(total * 100);
  if (PC <= 0) return null;
  const pICMS = percParaPPM(aliqICMS);
  const A = [percParaPPM(aliqCBS), percParaPPM(aliqIBSMun), percParaPPM(aliqIBSUF)]; // CBS, IBS-Mun, IBS-UF
  const i = pICMS / PPM;
  const b = (A[0] + A[1] + A[2]) / PPM;
  const V0 = roundDelphi(cenario === 'base_icms' ? PC * (1 - i) / (1 + b) : PC * (1 - i) / (1 + b * (1 - i)));
  const calcICMS = (somaIVA: number) => tributo(cenario === 'base_icms' ? PC : PC - somaIVA, pICMS);
  const gravar = (V: number, T: number[], icms: number): ComposicaoNota => ({
    base: V / 100, cbs: T[0] / 100, ibsMun: T[1] / 100, ibsUf: T[2] / 100,
    ibs: (T[1] + T[2]) / 100, icms: icms / 100,
  });
  const desloc = [0, -1, 1, -2, 2];

  // Fase 1: arredondamento normal (igual à calculadora da RFB)
  for (const d of desloc) {
    const V = V0 + d;
    const T = A.map(a => tributo(V, a));
    const icms = calcICMS(T[0] + T[1] + T[2]);
    if (V + T[0] + T[1] + T[2] + icms === PC) return gravar(V, T, icms);
  }
  // Fase 2: resíduo nos tributos, cada um dentro da tolerância de 0,01
  for (const d of desloc.slice(0, 3)) {
    const V = V0 + d;
    const T = A.map(a => tributo(V, a));
    for (let volta = 0; volta < 3; volta++) {
      const icms = calcICMS(T[0] + T[1] + T[2]);
      let res = PC - (V + T[0] + T[1] + T[2] + icms);
      if (res === 0) return gravar(V, T, icms);
      for (let j = 0; j < 3; j++) {
        const passo = res > 0 ? 1 : -1;
        while (res !== 0 && dentroTolerancia(T[j] + passo, V, A[j])) { T[j] += passo; res -= passo; }
      }
    }
  }
  return null;
}

'use client';

import { useEffect, useState } from 'react';
import { GiroProdutoCLD, GiroProdutoCLDResponse, GiroSimuladorCBSItem } from '@/types/giro';
import { qs } from '@/lib/utils';
import { useGiroFetch } from '@/hooks/useGiroFetch';
import { X, Loader2 } from 'lucide-react';
import { fecharNota, CenarioICMS, ComposicaoNota } from '@/lib/fechamentoRTC';

// Parâmetros da simulação usados para refazer a nota no preço novo
export interface ParamRTC {
  aliquotaCbs: number;   // CBS cheia (%) da tela
  ibsUf:       number;
  ibsMun:      number;
  cenario:     CenarioICMS;
}
const PARAM_RTC_PADRAO: ParamRTC = { aliquotaCbs: 10.4, ibsUf: 0.05, ibsMun: 0.05, cenario: 'base_icms' };
const perc4 = (v: number) => Math.round(v * 10000) / 10000;
const igual2 = (x: number | null | undefined, y: number) => x == null || Math.abs(x - y) < 0.005;

// Refaz a venda do produto no preço alvo com a mesma rotina do MVC (FecharNota), para
// a coluna "2027 no preço novo" sair centavo a centavo. As alíquotas são validadas
// refazendo primeiro a venda no preço atual: se não reproduzir o que o MVC devolveu,
// retorna null (a tela usa a proporção).
function notaNoPreco(s: GiroSimuladorCBSItem, cld: GiroProdutoCLD, preco: number, p: ParamRTC): ComposicaoNota | null {
  if (s.base_iva == null || s.icms_2027 == null || s.preco <= 0) return null;
  const pCbs = s.aliquota_cbs_efetiva;
  const pIbs = s.aliquota_ibs_efetiva ?? 0;
  // IBS-UF e IBS-Mun: parâmetro × fator de redução do produto (fator = CBS efetiva / CBS cheia)
  const fator = p.aliquotaCbs > 0 ? pCbs / p.aliquotaCbs : 1;
  let pUf = perc4(p.ibsUf * fator), pMun = perc4(p.ibsMun * fator);
  if (Math.abs(pUf + pMun - pIbs) > 0.00005) { pUf = perc4(pIbs / 2); pMun = perc4(pIbs - pUf); }
  // ICMS + FCP da saída: do cadastro; senão o efetivo do preço atual
  const a = cld.aliquotas_custos;
  const candidatos = [perc4(a.icms + (a.fcp ?? 0)), perc4(a.icms),
    perc4(s.icms_2027 / (p.cenario === 'base_icms' ? s.preco : s.preco - s.cbs_debito) * 100)];
  for (const pIcms of candidatos) {
    const atual = fecharNota(s.preco, pCbs, pUf, pMun, pIcms, p.cenario);
    if (!atual || !igual2(s.base_iva, atual.base) || !igual2(s.icms_2027, atual.icms)
      || !igual2(s.cbs_valor, atual.cbs) || !igual2(s.ibs_valor, atual.ibs)) continue;
    return fecharNota(preco, pCbs, pUf, pMun, pIcms, p.cenario);
  }
  return null;
}

interface Props {
  idDadospro: number;
  codFilial:  number;
  onClose:    () => void;
  // Quando aberto pelo Simulador CBS 2027: linha já calculada pelo
  // /api/giro/simulador-cbs, exibida lado a lado com o CLD de hoje.
  simulacao?: GiroSimuladorCBSItem;
}

// Texto do CST de PIS/COFINS de hoje (ex.: "01" ou "PIS 01 · COFINS 06" quando diferem).
function textoCstPisCofins(c: GiroProdutoCLD): string {
  const pis = (c.aliquotas_custos.cst_pis || '').trim();
  const cof = (c.aliquotas_custos.cst_cofins || '').trim();
  if (!pis && !cof) return 'sem CST';
  return pis === cof ? `CST ${pis}` : `PIS ${pis || '—'} · COFINS ${cof || '—'}`;
}

// Coluna "Hoje" vem do próprio CLD do modal (débitos/créditos da última NF); coluna
// "2027" vem da linha calculada pelo simulador, no preço atual. Terceira coluna: o
// mesmo 2027 no preço novo marcado (ou no sugerido): o que sai da venda (base, ICMS,
// CBS, IBS, custo fixo/comissão) acompanha o preço; o crédito da compra não muda.
// Regime normal: montado como a Troca Rápida de Custo e Preço do Retaguarda,
// Custo CLD = valor da nota + (débito − crédito de ICMS) + (débito − crédito federal)
// + custo fixo/comissão.
type TipoLinha = 'info' | 'base' | 'icms' | 'fed' | 'fixo' | 'total' | 'res';
interface LinhaComp {
  label:       string;
  hoje:        string;
  futuro:      string;
  alvo:        string;
  tipo:        TipoLinha;
  destaque?:   boolean;   // subtotal (= ...)
  dica?:       string;    // tooltip do rótulo
  alerta?:     boolean;
  alertaAlvo?: boolean;
}

const COR_LINHA: Record<TipoLinha, string> = {
  info:  'text-muted-foreground',
  base:  '',
  icms:  'bg-amber-50/80',
  fed:   'bg-sky-50/80',
  fixo:  '',
  total: 'bg-slate-100 font-semibold',
  res:   '',
};
const COR_ROTULO: Record<TipoLinha, string> = {
  info:  'text-muted-foreground',
  base:  'text-foreground',
  icms:  'text-amber-900',
  fed:   'text-sky-900',
  fixo:  'text-foreground',
  total: 'text-foreground',
  res:   'text-muted-foreground',
};

function Comparativo2027({ s, cld, precoNovo, credSimples, paramRtc }: {
  s: GiroSimuladorCBSItem; cld: GiroProdutoCLD; precoNovo?: number | null;
  credSimples?: string;   // "Crédito fornec. Simples (%)" da tela: limite do crédito de fornecedor do Simples
  paramRtc?: ParamRTC;
}) {
  // |v| < 0,005 sai como 0,00 (sem "-0,00" de arredondamento)
  const fmt = (v: number | null | undefined) => v == null ? '—'
    : (Math.abs(v) < 0.005 ? 0 : v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const pct = (v: number | null | undefined) => v == null ? '—' : `${fmt(v)}%`;
  const neg = (v: number | null | undefined) => v == null ? '—' : `− ${fmt(v)}`;
  const benef: Record<string, string> = { perdeu: 'Perdeu benefício', ganhou: 'Ganhou benefício', sem_mudanca: 'Sem mudança' };
  const a = cld.aliquotas_custos;
  const simples = s.aliq_das_hoje != null;

  // Preço da terceira coluna: o preço novo marcado; sem marcação, o sugerido
  const alvo = precoNovo != null && precoNovo > 0 ? precoNovo : s.preco_sugerido ?? null;
  const rotuloAlvo = precoNovo != null && precoNovo > 0 ? 'no preço novo' : 'no sugerido';
  const temAlvo = alvo != null && alvo > 0 && s.preco > 0 && Math.abs(alvo - s.preco) >= 0.005
    && s.coef_fixo != null && s.coef_preco != null;
  const pAlvo = temAlvo ? (alvo as number) : 0;
  const f = temAlvo ? pAlvo / s.preco : 1;
  const esc = (v: number | null | undefined) => v == null ? null : v * f;
  // Venda no preço alvo refeita como no MVC (sem ela, proporção do preço atual)
  const notaA = temAlvo && !simples ? notaNoPreco(s, cld, pAlvo, paramRtc ?? PARAM_RTC_PADRAO) : null;

  // Custo fixo + comissão (% sobre o preço)
  const pFixo = ((a.custo_fixo ?? 0) + (a.comissao ?? 0)) / 100;

  // Composição da alíquota de saída: ICMS cheio × base (% reduzida) = efetivo; FCP na mesma base.
  // MVC antigo (sem icms_nominal/base_icms): só o efetivo, base tratada como 100%.
  const baseIcms  = a.base_icms ?? 100;
  const icmsNom   = a.icms_nominal ?? a.icms;
  const icmsEf    = a.icms;
  const fcpNom    = a.fcp ?? 0;
  const fcpEf     = a.fcp_efetivo ?? fcpNom * baseIcms / 100;
  const temFcp    = fcpNom > 0.00001;
  // Composição só na dica (passar o mouse no rótulo), para a tabela caber no card
  const reduzida  = Math.abs(baseIcms - 100) >= 0.0005;
  const pctBaseTxt = `${baseIcms.toLocaleString('pt-BR', { minimumFractionDigits: 0, maximumFractionDigits: 3 })}%`;
  const composicaoIcms = `ICMS ${pct(icmsNom)}${temFcp ? ` + FCP ${pct(fcpNom)}` : ''}${reduzida ? ` × base ${pctBaseTxt}` : ''} = ${pct(icmsEf + fcpEf)}`;
  // Separa ICMS e FCP de um débito somado, na proporção das alíquotas efetivas (FCP arredondado no centavo)
  const separa = (tot: number | null) => {
    if (tot == null) return { icms: null as number | null, fcp: null as number | null };
    const soma = icmsEf + fcpEf;
    const fcp = temFcp && soma > 0 ? Math.round(tot * fcpEf / soma * 100) / 100 : 0;
    return { icms: tot - fcp, fcp };
  };

  // ICMS: hoje do CLD; 2027 do simulador (crédito = débito − a pagar)
  const icmsDebH  = cld.impostos_debitos.icms + (cld.impostos_debitos.fcp ?? 0);
  const icmsCredH = cld.impostos_creditos.icms;
  const icmsPagH  = icmsDebH - icmsCredH;
  const temIcms27 = s.icms_2027 != null && s.icms_pagar_2027 != null;
  const icmsDeb27  = temIcms27 ? s.icms_2027 as number : null;
  const icmsPag27  = temIcms27 ? s.icms_pagar_2027 as number : null;
  const icmsCred27 = temIcms27 ? (s.icms_2027 as number) - (s.icms_pagar_2027 as number) : null;
  const icmsDebA   = notaA ? notaA.icms : icmsDeb27 != null ? icmsDeb27 * f : null;
  const icmsPagA   = icmsDebA != null && icmsCred27 != null ? icmsDebA - icmsCred27 : null;

  // Federal: PIS/COFINS hoje, CBS/IBS em 2027
  const fedDebH  = cld.impostos_debitos.pis  + cld.impostos_debitos.cofins;
  const fedCredH = cld.impostos_creditos.pis + cld.impostos_creditos.cofins;
  const fedPagH  = cld.impostos_a_pagar.pis  + cld.impostos_a_pagar.cofins;
  const fedDebA  = notaA ? notaA.cbs + notaA.ibs : s.cbs_debito * f;
  const fedPagA  = fedDebA - s.cbs_credito;

  // Custo CLD no preço alvo: soma das parcelas (com o ICMS do simulador) ou, sem ele, a fórmula
  const custoAlvo = !temAlvo ? null
    : icmsPagA != null ? s.custo + icmsPagA + fedPagA + pAlvo * pFixo
    : (s.coef_fixo as number) + (s.coef_preco as number) * pAlvo;
  const margemAlvo = custoAlvo != null ? (pAlvo - custoAlvo) * 100 / pAlvo : null;
  const lucroHoje = s.preco - s.custo_cld_hoje;
  const lucro2027 = s.preco - s.custo_cld_2027;
  const lucroAlvo = custoAlvo != null ? pAlvo - custoAlvo : null;

  const resultado: LinhaComp[] = [
    { label: 'Preço', hoje: fmt(s.preco), futuro: fmt(s.preco), alvo: fmt(alvo), tipo: 'res' },
    { label: 'Lucro líquido', hoje: fmt(lucroHoje), futuro: fmt(lucro2027), alvo: fmt(lucroAlvo), tipo: 'res',
      alerta: lucro2027 < lucroHoje - 0.005, alertaAlvo: lucroAlvo != null && lucroAlvo < lucroHoje - 0.005 },
  ];

  const linhas: LinhaComp[] = simples ? [
    { label: 'Tributo federal', hoje: 'PIS/COFINS no DAS', futuro: 'CBS+IBS no DAS', alvo: '', tipo: 'info' },
    { label: 'Situação', hoje: `CST ${s.cst_pis || '—'}${s.simples_monofasico ? ' · monofásico (segregado)' : ''}`,
      futuro: s.simples_monofasico ? 'sem segregação' : 'sem mudança', alvo: '', tipo: 'info' },
    { label: 'Alíquota do DAS', hoje: pct(s.aliq_das_hoje), futuro: pct(s.aliq_das_2027), alvo: pct(s.aliq_das_2027), tipo: 'info',
      alerta: (s.aliq_das_2027 ?? 0) > (s.aliq_das_hoje ?? 0) + 0.005 },
    { label: 'Parte federal no DAS', hoje: fmt(s.pis_cofins_pagar), futuro: fmt(s.cbs_pagar), alvo: fmt(esc(s.cbs_pagar)), tipo: 'fed' },
    { label: 'Custo (compra + fixos + DAS)', hoje: fmt(s.custo_cld_hoje), futuro: fmt(s.custo_cld_2027),
      alvo: fmt(temAlvo ? (s.coef_fixo as number) + (s.coef_preco as number) * pAlvo : null), tipo: 'total' },
    ...resultado,
    { label: 'Margem', hoje: pct(s.margem_hoje), futuro: pct(s.margem_2027),
      alvo: pct(temAlvo ? (pAlvo - (s.coef_fixo as number) - (s.coef_preco as number) * pAlvo) * 100 / pAlvo : null), tipo: 'res',
      alerta: s.margem_2027 < s.margem_hoje - 0.005 },
  ] : [
    { label: 'Tributo federal', hoje: 'PIS + COFINS', futuro: `CBS ${pct(s.aliquota_cbs_efetiva)} + IBS ${pct(s.aliquota_ibs_efetiva ?? 0)}`, alvo: '', tipo: 'info' },
    { label: 'Situação', hoje: textoCstPisCofins(cld),
      futuro: s.sem_cclasstrib ? 'sem cClassTrib (000.001)' : `cClassTrib ${s.cclasstrib.slice(0, 3)}.${s.cclasstrib.slice(3)}`, alvo: '', tipo: 'info' },
    { label: 'Alíquota federal', hoje: `${pct(a.pis)} + ${pct(a.cofins)}`, futuro: `${pct(s.aliquota_cbs_efetiva)} + ${pct(s.aliquota_ibs_efetiva ?? 0)}`, alvo: '', tipo: 'info' },

    { label: 'Valor da nota (custo)', hoje: fmt(cld.custo), futuro: fmt(s.custo), alvo: temAlvo ? fmt(s.custo) : '', tipo: 'base' },

    // Débito da venda numa linha só; composição e separação ICMS/FCP na dica do rótulo
    { label: temFcp ? `Débito ICMS + FCP na venda (${pct(icmsEf + fcpEf)})` : `Débito ICMS na venda (${pct(icmsEf)})`,
      hoje: fmt(icmsDebH), futuro: fmt(icmsDeb27), alvo: fmt(icmsDebA), tipo: 'icms',
      dica: temFcp && icmsDeb27 != null
        ? `${composicaoIcms}\nHoje: ICMS ${fmt(cld.impostos_debitos.icms)} · FCP ${fmt(cld.impostos_debitos.fcp ?? 0)}\n2027: ICMS ${fmt(separa(icmsDeb27).icms)} · FCP ${fmt(separa(icmsDeb27).fcp)}`
        : composicaoIcms },
    { label: s.icms_presumido ? 'Crédito de ICMS (presumido)' : 'Crédito de ICMS (nota)', hoje: neg(icmsCredH), futuro: neg(icmsCred27), alvo: neg(icmsCred27), tipo: 'icms',
      dica: s.icms_presumido && s.custo > 0 ? `Sem NF de compra: ${pct(icmsCredH / s.custo * 100)} × custo ${fmt(s.custo)}` : undefined },
    { label: 'ICMS a pagar', hoje: fmt(icmsPagH), futuro: fmt(icmsPag27), alvo: fmt(icmsPagA), tipo: 'icms', destaque: true },

    ...(s.base_iva != null ? [
      { label: 'Base CBS/IBS', hoje: '—', futuro: fmt(s.base_iva), alvo: fmt(notaA ? notaA.base : esc(s.base_iva)), tipo: 'fed' } as LinhaComp,
    ] : []),
    { label: 'Débito federal na venda', hoje: fmt(fedDebH), futuro: fmt(s.cbs_debito), alvo: fmt(fedDebA), tipo: 'fed',
      dica: s.cbs_valor != null ? `2027: CBS ${fmt(s.cbs_valor)} · IBS ${fmt(s.ibs_valor ?? 0)}` : undefined },
    { label: 'Crédito federal (última NF)', hoje: neg(fedCredH), futuro: neg(s.cbs_credito), alvo: neg(s.cbs_credito), tipo: 'fed',
      // Fornecedor do Simples: crédito limitado ao que ele recolhe no DAS (LC 214/2025,
      // art. 47, § 9º, II), estimado em "Crédito fornec. Simples (%)" × valor da nota
      dica: s.fornecedor_simples
        ? `Fornecedor do Simples: ${credSimples ?? '1,0'}% × ${fmt(s.custo)}`
        : s.credito_cbs != null ? `2027: CBS ${fmt(s.credito_cbs)} · IBS ${fmt(s.credito_ibs ?? 0)}` : undefined },
    { label: 'Federal a pagar', hoje: fmt(fedPagH), futuro: fmt(s.cbs_pagar), alvo: fmt(fedPagA), tipo: 'fed', destaque: true },

    ...(pFixo > 0 ? [
      { label: `Custo fixo + comissão (${pct(pFixo * 100)})`, hoje: fmt(s.preco * pFixo), futuro: fmt(s.preco * pFixo),
        alvo: fmt(temAlvo ? pAlvo * pFixo : null), tipo: 'fixo' } as LinhaComp,
    ] : []),

    { label: 'Custo CLD', hoje: fmt(s.custo_cld_hoje), futuro: fmt(s.custo_cld_2027), alvo: fmt(custoAlvo), tipo: 'total' },
    ...resultado,
    { label: 'Margem CLD', hoje: pct(s.margem_hoje), futuro: pct(s.margem_2027), alvo: pct(margemAlvo), tipo: 'res',
      alerta: s.margem_2027 < s.margem_hoje - 0.005, alertaAlvo: margemAlvo != null && margemAlvo < s.margem_hoje - 0.005 },
  ];

  // "0,13 (CBS 0,13 · IBS 0,00)" vira o valor com o detalhe numa segunda linha menor
  const valor = (v: string) => {
    const i = v.indexOf(' (');
    if (i < 0) return v;
    return <>{v.slice(0, i)}<span className="block text-[10px] font-normal text-muted-foreground">{v.slice(i + 2, -1)}</span></>;
  };

  // Sinal da parcela na soma do custo CLD (coluna da esquerda)
  const sinal = (l: LinhaComp) =>
    l.tipo === 'total' ? '=' : l.destaque ? '+' : '';

  return (
    <div className="rounded-lg border border-indigo-200 p-3">
      <div className="flex items-center justify-between mb-1">
        <p className="text-xs font-semibold text-indigo-700">Simulação CBS/IBS 2027{simples && ' · Simples Nacional (DAS)'}</p>
        <p className="text-[10px] text-muted-foreground">
          {simples
            ? 'cesta básica / redução da CBS não reduzem o DAS'
            : s.sem_cclasstrib
            ? 'sem cClassTrib · alíquota cheia'
            : `cClassTrib ${s.cclasstrib.slice(0, 3)}.${s.cclasstrib.slice(3)} · ${s.tratamento_cbs}${s.cclasstrib_do_ncm ? ' (NCM)' : ''}`}
          {' · '}{benef[s.beneficio]}
          {s.fornecedor_simples && ' · fornecedor do Simples'}
        </p>
      </div>
      {(s.fornecedor !== undefined || s.secao || s.grupo) && (
        <p className="mb-1 text-[11px] text-muted-foreground">
          {s.fornecedor !== undefined && (<>Fornecedor padrão: <span className="font-medium text-foreground">{s.fornecedor || 'sem fornecedor ativo'}</span></>)}
          {s.secao && (<>{s.fornecedor !== undefined && ' · '}Seção: <span className="font-medium text-foreground">{s.secao}</span></>)}
          {s.grupo && (<> · Grupo: <span className="font-medium text-foreground">{s.grupo}</span></>)}
        </p>
      )}
      {!simples && (
        <p className="mb-2 text-[11px] leading-snug">
          <span className="font-semibold">Custo CLD</span> = valor da nota
          {' + '}<span className="rounded bg-amber-100 px-1 text-amber-900">(débito − crédito de ICMS)</span>
          {' + '}<span className="rounded bg-sky-100 px-1 text-sky-900">(débito − crédito de PIS/COFINS → CBS/IBS)</span>
          {pFixo > 0 && ' + custo fixo/comissão'}
        </p>
      )}
      <table className="w-full text-xs border-separate border-spacing-0">
        <thead>
          <tr className="text-muted-foreground">
            <th className="text-left font-medium py-1"></th>
            <th className="w-3"></th>
            <th className="text-right font-medium py-1 px-1">Hoje</th>
            <th className="text-right font-medium py-1 px-1">2027 <span className="font-normal">no preço atual</span></th>
            {temAlvo && (
              <th className="text-right font-medium py-1 px-1 text-indigo-800 bg-indigo-50/70"
                title="Mesmo cálculo de 2027 refeito no preço novo: base, ICMS, CBS e IBS acompanham o preço; o crédito da compra não muda">
                2027 <span className="font-normal">{rotuloAlvo}</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {linhas.map((l) => {
            const borda = l.tipo === 'total' || l.label === 'Preço' ? 'border-t-2 border-slate-300' : 'border-t';
            const forte = l.destaque || l.tipo === 'total';
            return (
              <tr key={l.label} className={COR_LINHA[l.tipo]}>
                <td title={l.dica} className={`py-1 pl-1 ${borda} ${COR_ROTULO[l.tipo]}${l.dica ? ' cursor-help underline decoration-dotted underline-offset-2' : ''} ${forte ? 'font-semibold' : ''} ${l.tipo === 'info' ? 'text-[11px]' : ''} whitespace-nowrap`}>{l.label}</td>
                <td className={`py-1 text-center font-mono text-muted-foreground ${borda}`}>{sinal(l)}</td>
                <td className={`py-1 px-1 text-right font-mono ${borda} ${forte ? 'font-semibold' : ''} ${l.tipo === 'info' ? 'text-[11px]' : ''} whitespace-nowrap`}>{valor(l.hoje)}</td>
                <td className={`py-1 px-1 text-right font-mono ${borda} ${l.alerta ? 'text-red-600 font-semibold' : forte ? 'font-semibold' : ''} ${l.tipo === 'info' ? 'text-[11px]' : ''} whitespace-nowrap`}>{valor(l.futuro)}</td>
                {temAlvo && (
                  <td className={`py-1 px-1 text-right font-mono ${borda} ${l.tipo === 'icms' || l.tipo === 'fed' || l.tipo === 'total' ? '' : 'bg-indigo-50/70'} ${l.alertaAlvo ? 'text-red-600 font-semibold' : l.label === 'Preço' ? 'font-semibold text-indigo-800' : forte ? 'font-semibold' : ''} whitespace-nowrap`}>
                    {valor(l.alvo)}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const fmt2 = (v: number) =>
  v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function Bloco({ titulo, linhas }: { titulo: string; linhas: [string, string][] }) {
  return (
    <div className="rounded-lg border p-3">
      <p className="text-xs font-semibold text-muted-foreground mb-2">{titulo}</p>
      <dl className="space-y-1">
        {linhas.map(([label, valor]) => (
          <div key={label} className="flex items-center justify-between text-xs">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-mono font-medium">{valor}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

// Conteúdo do CLD (resumo, comparativo 2027, CSTs e blocos de impostos). Usado no
// modal e, no Simulador CBS/IBS, na linha de detalhe aberta embaixo do produto
// (layout "linha": tudo lado a lado para caber na largura da tabela).
export function CLDDetalhe({ idDadospro, codFilial, simulacao, precoNovo, credSimples, credIcmsPres, paramRtc, layout = 'modal', onCarregado }: {
  idDadospro:   number;
  codFilial:    number;
  simulacao?:   GiroSimuladorCBSItem;
  precoNovo?:   number | null;        // preço novo marcado: 3ª coluna do comparativo 2027
  credSimples?: string;               // % de crédito de fornecedor do Simples (parâmetro da tela)
  credIcmsPres?: { p000: string; p020: string }; // simulador: crédito de ICMS presumido sem NF ligado
  paramRtc?:    ParamRTC;             // alíquotas/cenário da tela para refazer a nota no preço novo
  layout?:      'modal' | 'linha';
  onCarregado?: (cld: GiroProdutoCLD) => void;
}) {
  // Simulador com crédito de ICMS presumido e produto sem NF: o CLD de hoje usa a mesma regra da lista
  const pres = credIcmsPres && simulacao?.icms_presumido ? credIcmsPres : undefined;
  const path = `/api/giro/produto-cld${qs({ id_dadospro: String(idDadospro), cod_filial: String(codFilial),
    ...(pres ? { cred_icms_presumido: '1', cred_presumido_000: pres.p000.trim().replace(',', '.'), cred_presumido_020: pres.p020.trim().replace(',', '.') } : {}) })}`;
  const { data, loading, error } = useGiroFetch<GiroProdutoCLDResponse>(path);
  const cld = data?.cld;
  const linha = layout === 'linha';

  useEffect(() => { if (cld && onCarregado) onCarregado(cld); }, [cld, onCarregado]);

  if (loading) {
    return (
      <div className={`flex items-center justify-center gap-2 text-sm text-muted-foreground ${linha ? 'py-4' : 'py-12'}`}>
        <Loader2 className="h-4 w-4 animate-spin" /> Calculando...
      </div>
    );
  }
  if (error) return <p className={`text-sm text-destructive text-center ${linha ? 'py-3' : 'py-8'}`}>{error}</p>;
  if (!cld) return null;

  const resumo = (
    <div className={`grid ${linha ? 'gap-2 grid-cols-3 xl:grid-cols-6' : 'gap-3 grid-cols-2 lg:grid-cols-5'}`}>
      {linha && (
        <div className="rounded-lg border bg-muted/30 px-2 py-1.5">
          <p className="text-[10px] text-muted-foreground">Preço / Custo</p>
          <p className="text-sm font-bold font-mono">{fmt2(cld.preco)} <span className="font-normal text-muted-foreground">/ {fmt2(cld.custo)}</span></p>
        </div>
      )}
      {([
        ['Imposto', fmt2(cld.imposto), ''],
        ['Custo CLD', fmt2(cld.custo_liquido.custo), ''],
        ['Lucro CLD', fmt2(cld.lucro_liquido), cld.lucro_liquido < 0 ? 'text-red-600' : 'text-green-700'],
        ['Margem CLD', `${fmt2(cld.margem_cld)}%`, ''],
        ['Markup CLD', `${fmt2(cld.markup_cld)}%`, ''],
      ] as [string, string, string][]).map(([label, valor, cor]) => (
        <div key={label} className={`rounded-lg border bg-muted/30 ${linha ? 'px-2 py-1.5' : 'p-3'}`}>
          <p className="text-[10px] text-muted-foreground">{label}</p>
          <p className={`text-sm font-bold ${cor}`}>{valor}</p>
        </div>
      ))}
    </div>
  );

  const comparativo = simulacao && (
    <>
      <Comparativo2027 s={simulacao} cld={cld} precoNovo={precoNovo} credSimples={credSimples} paramRtc={paramRtc} />
      {simulacao.aliq_das_hoje == null && Math.abs(simulacao.margem_hoje - cld.margem_cld) > 0.01 && (
        <p className="text-[11px] text-amber-700">
          Margem de hoje no simulador ({fmt2(simulacao.margem_hoje)}%) difere do CLD ({fmt2(cld.margem_cld)}%):
          os dados do produto mudaram desde o cálculo da lista.
        </p>
      )}
    </>
  );

  const csts = (
    <div className={`grid gap-3 ${linha ? 'grid-cols-2' : 'grid-cols-1 sm:grid-cols-2'}`}>
      <div className={`rounded-lg border ${linha ? 'p-2' : 'p-3'}`}>
        <p className="text-xs font-semibold text-muted-foreground mb-2">CST ICMS</p>
        <div className="space-y-1 text-xs">
          <div className="flex justify-between gap-2"><span className="text-muted-foreground">XML (entrada)</span><span className="font-medium text-right">{cld.cst_desc_entrada || '—'}</span></div>
          <div className="flex justify-between gap-2"><span className="text-muted-foreground">Saída</span><span className="font-medium text-right">{cld.cst_desc_saida || '—'}</span></div>
        </div>
      </div>
      <div className={`rounded-lg border ${linha ? 'p-2' : 'p-3'}`}>
        <p className="text-xs font-semibold text-muted-foreground mb-2">CST PIS / COFINS (saída)</p>
        <div className="space-y-1 text-xs">
          <div className="flex justify-between gap-2"><span className="text-muted-foreground">PIS</span><span className="font-medium font-mono">{cld.aliquotas_custos.cst_pis || '—'} · {fmt2(cld.aliquotas_custos.pis)}%</span></div>
          <div className="flex justify-between gap-2"><span className="text-muted-foreground">COFINS</span><span className="font-medium font-mono">{cld.aliquotas_custos.cst_cofins || '—'} · {fmt2(cld.aliquotas_custos.cofins)}%</span></div>
        </div>
      </div>
    </div>
  );

  const blocos = (
    <div className={`grid gap-3 ${linha ? 'grid-cols-3' : 'grid-cols-2 lg:grid-cols-3'}`}>
      <Bloco titulo="Alíquotas e Custos" linhas={[
        ...(cld.aliquotas_custos.icms_nominal != null ? [
          ['ICMS (alíquota cheia)', fmt2(cld.aliquotas_custos.icms_nominal)] as [string, string],
          ['Base de cálculo (%)',   fmt2(cld.aliquotas_custos.base_icms ?? 100)] as [string, string],
        ] : []),
        ['ICMS efetivo', fmt2(cld.aliquotas_custos.icms)],
        ['FCP',          fmt2(cld.aliquotas_custos.fcp)],
        ...(cld.aliquotas_custos.fcp_efetivo != null && Math.abs(cld.aliquotas_custos.fcp_efetivo - cld.aliquotas_custos.fcp) >= 0.005
          ? [['FCP efetivo', fmt2(cld.aliquotas_custos.fcp_efetivo)] as [string, string]] : []),
        ['PIS',        fmt2(cld.aliquotas_custos.pis)],
        ['COFINS',     fmt2(cld.aliquotas_custos.cofins)],
        ['Custo Fixo', fmt2(cld.aliquotas_custos.custo_fixo)],
        ['Comissão',   fmt2(cld.aliquotas_custos.comissao)],
      ]} />
      <Bloco titulo="Impostos Créditos" linhas={[
        ['ICMS',   fmt2(cld.impostos_creditos.icms)],
        ['PIS',    fmt2(cld.impostos_creditos.pis)],
        ['COFINS', fmt2(cld.impostos_creditos.cofins)],
      ]} />
      <Bloco titulo="Impostos Débitos" linhas={[
        ['ICMS',   fmt2(cld.impostos_debitos.icms)],
        ['PIS',    fmt2(cld.impostos_debitos.pis)],
        ['COFINS', fmt2(cld.impostos_debitos.cofins)],
        ['FCP',    fmt2(cld.impostos_debitos.fcp ?? 0)],
      ]} />
      <Bloco titulo="Impostos a Pagar" linhas={[
        ['ICMS',   fmt2(cld.impostos_a_pagar.icms)],
        ['PIS',    fmt2(cld.impostos_a_pagar.pis)],
        ['COFINS', fmt2(cld.impostos_a_pagar.cofins)],
        ['FCP',    fmt2(cld.impostos_a_pagar.fcp ?? 0)],
      ]} />
      <Bloco titulo="Custo Líquido" linhas={[
        ['Custo', fmt2(cld.custo_liquido.custo)],
      ]} />
      <Bloco titulo="NF de referência" linhas={[
        ['Nº',   cld.nf.numero ? String(cld.nf.numero) : '—'],
        ['Data', cld.nf.data || '—'],
        ['CFOP', cld.nf.cfop || (cld.nf.icms_presumido ? 'sem NF · ICMS presumido' : '—')],
      ]} />
    </div>
  );

  if (linha) {
    return (
      <div className="space-y-2">
        {resumo}
        <div className="grid gap-3 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
          <div className="space-y-2">{comparativo}</div>
          <div className="space-y-2">{csts}{blocos}</div>
        </div>
      </div>
    );
  }

  return (
    <>
      {resumo}
      {comparativo}
      {/* Preço / Custo */}
      <div className="grid grid-cols-2 gap-3">
        <div className="rounded-lg border p-3">
          <p className="text-[10px] text-muted-foreground">Preço atual</p>
          <p className="text-sm font-mono font-medium">{fmt2(cld.preco)}</p>
        </div>
        <div className="rounded-lg border p-3">
          <p className="text-[10px] text-muted-foreground">Custo atual</p>
          <p className="text-sm font-mono font-medium">{fmt2(cld.custo)}</p>
        </div>
      </div>
      {csts}
      {blocos}
    </>
  );
}

export default function GiroProdutoCLDModal({ idDadospro, codFilial, onClose, simulacao }: Props) {
  useEffect(() => {
    const onEsc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onEsc);
    return () => document.removeEventListener('keydown', onEsc);
  }, [onClose]);

  const [cld, setCld] = useState<GiroProdutoCLD | null>(null);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl rounded-lg bg-white shadow-xl max-h-[90vh] overflow-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b px-4 py-3 sticky top-0 bg-white">
          <div>
            <h2 className="text-sm font-bold">Custo Líquido / Lucro Líquido com Impostos</h2>
            {cld && <p className="text-xs text-muted-foreground truncate max-w-md">{cld.produto}</p>}
          </div>
          <button onClick={onClose} className="text-muted-foreground hover:text-foreground">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          <CLDDetalhe idDadospro={idDadospro} codFilial={codFilial} simulacao={simulacao} onCarregado={setCld} />
        </div>
      </div>
    </div>
  );
}

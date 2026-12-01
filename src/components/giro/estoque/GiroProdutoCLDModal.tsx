'use client';

import { useEffect, useState } from 'react';
import { GiroProdutoCLD, GiroProdutoCLDResponse, GiroSimuladorCBSItem } from '@/types/giro';
import { qs } from '@/lib/utils';
import { useGiroFetch } from '@/hooks/useGiroFetch';
import { X, Loader2 } from 'lucide-react';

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

// Coluna "Hoje" vem do próprio CLD do modal (débitos/créditos de PIS+COFINS da
// última NF); coluna "2027" vem da linha calculada pelo simulador, no preço atual.
// Terceira coluna: o mesmo 2027 no preço novo marcado (ou no sugerido). Tudo o que
// sai da venda (base, ICMS, CBS, IBS) é proporcional ao preço; o crédito da compra
// não muda; custo CLD = parte fixa + coeficiente × preço (mesma fórmula do sugerido).
function Comparativo2027({ s, cld, precoNovo }: { s: GiroSimuladorCBSItem; cld: GiroProdutoCLD; precoNovo?: number | null }) {
  const fmt = (v: number | null) => v == null ? '—' : v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const pct = (v: number | null) => v == null ? '—' : `${fmt(v)}%`;
  const benef: Record<string, string> = { perdeu: 'Perdeu benefício', ganhou: 'Ganhou benefício', sem_mudanca: 'Sem mudança' };
  const a = cld.aliquotas_custos;
  const debHoje  = cld.impostos_debitos.pis  + cld.impostos_debitos.cofins;
  const credHoje = cld.impostos_creditos.pis + cld.impostos_creditos.cofins;
  const pagHoje  = cld.impostos_a_pagar.pis  + cld.impostos_a_pagar.cofins;
  const simples = s.aliq_das_hoje != null;

  // Preço da terceira coluna: o preço novo marcado; sem marcação, o sugerido
  const alvo = precoNovo != null && precoNovo > 0 ? precoNovo : s.preco_sugerido ?? null;
  const rotuloAlvo = precoNovo != null && precoNovo > 0 ? 'no preço novo' : 'no sugerido';
  const temAlvo = alvo != null && alvo > 0 && s.preco > 0 && Math.abs(alvo - s.preco) >= 0.005
    && s.coef_fixo != null && s.coef_preco != null;
  const f = temAlvo ? (alvo as number) / s.preco : 1;
  const esc = (v: number | null | undefined) => v == null ? null : v * f;
  const custoAlvo = temAlvo ? (s.coef_fixo as number) + (s.coef_preco as number) * (alvo as number) : null;
  const margemAlvo = temAlvo && custoAlvo != null ? ((alvo as number) - custoAlvo) * 100 / (alvo as number) : null;
  const debAlvo = esc(s.cbs_debito);
  // Lucro líquido por unidade (preço − custo CLD), embaixo do preço
  const lucroHoje = s.preco - s.custo_cld_hoje;
  const lucro2027 = s.preco - s.custo_cld_2027;
  const lucroAlvo = temAlvo && custoAlvo != null ? (alvo as number) - custoAlvo : null;

  // [rótulo, hoje, 2027 no preço atual, 2027 no preço alvo, alerta 2027, alerta alvo]
  type L = [string, string, string, string, boolean?, boolean?];
  const lucroLinha: L = ['Lucro líquido', fmt(lucroHoje), fmt(lucro2027), fmt(lucroAlvo),
    lucro2027 < lucroHoje - 0.005, lucroAlvo != null && lucroAlvo < lucroHoje - 0.005];
  const linhas: L[] = simples ? [
    ['Tributo federal', 'PIS/COFINS no DAS', 'CBS+IBS no DAS', ''],
    ['Situação', `CST ${s.cst_pis || '—'}${s.simples_monofasico ? ' · monofásico (segregado)' : ''}`,
      s.simples_monofasico ? 'sem segregação' : 'sem mudança', ''],
    ['Alíquota do DAS', pct(s.aliq_das_hoje ?? null), pct(s.aliq_das_2027 ?? null), pct(s.aliq_das_2027 ?? null), (s.aliq_das_2027 ?? 0) > (s.aliq_das_hoje ?? 0) + 0.005],
    ['Parte federal no DAS', fmt(s.pis_cofins_pagar), fmt(s.cbs_pagar), fmt(esc(s.cbs_pagar))],
    ['Custo (compra + fixos + DAS)', fmt(s.custo_cld_hoje), fmt(s.custo_cld_2027), fmt(custoAlvo)],
    ['Margem', pct(s.margem_hoje), pct(s.margem_2027), pct(margemAlvo),
      s.margem_2027 < s.margem_hoje - 0.005, margemAlvo != null && margemAlvo < s.margem_hoje - 0.005],
    ['Preço', fmt(s.preco), fmt(s.preco), fmt(alvo)],
    lucroLinha,
  ] : [
    ['Tributo federal', 'PIS + COFINS', `CBS ${pct(s.aliquota_cbs_efetiva)} + IBS ${pct(s.aliquota_ibs_efetiva ?? 0)}`, ''],
    ['Situação', textoCstPisCofins(cld),
      s.sem_cclasstrib ? 'sem cClassTrib (000.001)' : `cClassTrib ${s.cclasstrib.slice(0, 3)}.${s.cclasstrib.slice(3)}`, ''],
    ['Alíquota', `${pct(a.pis)} + ${pct(a.cofins)}`, `${pct(s.aliquota_cbs_efetiva)} + ${pct(s.aliquota_ibs_efetiva ?? 0)}`, ''],
    ...(s.base_iva != null ? [
      ['Base CBS/IBS', '—', fmt(s.base_iva), fmt(esc(s.base_iva))] as L,
      ['ICMS + FCP na venda', fmt(cld.impostos_debitos.icms + (cld.impostos_debitos.fcp ?? 0)), fmt(s.icms_2027 ?? null), fmt(esc(s.icms_2027))] as L,
    ] : []),
    ['Débito', fmt(debHoje),
      s.cbs_valor != null ? `${fmt(s.cbs_debito)} (CBS ${fmt(s.cbs_valor)} · IBS ${fmt(s.ibs_valor ?? 0)})` : fmt(s.cbs_debito),
      s.cbs_valor != null ? `${fmt(debAlvo)} (CBS ${fmt(esc(s.cbs_valor))} · IBS ${fmt(esc(s.ibs_valor ?? 0))})` : fmt(debAlvo)],
    ['Crédito (última NF)', fmt(credHoje),
      s.credito_cbs != null ? `${fmt(s.cbs_credito)} (CBS ${fmt(s.credito_cbs)} · IBS ${fmt(s.credito_ibs ?? 0)})` : fmt(s.cbs_credito),
      fmt(s.cbs_credito)],
    ['A pagar', fmt(pagHoje), fmt(s.cbs_pagar), fmt(debAlvo != null ? debAlvo - s.cbs_credito : null)],
    ['Custo CLD', fmt(s.custo_cld_hoje), fmt(s.custo_cld_2027), fmt(custoAlvo)],
    ['Margem CLD', pct(s.margem_hoje), pct(s.margem_2027), pct(margemAlvo),
      s.margem_2027 < s.margem_hoje - 0.005, margemAlvo != null && margemAlvo < s.margem_hoje - 0.005],
    ['Preço', fmt(s.preco), fmt(s.preco), fmt(alvo)],
    lucroLinha,
  ];
  return (
    <div className="rounded-lg border border-indigo-200 p-3">
      <div className="flex items-center justify-between mb-2">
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
      <table className="w-full text-xs">
        <thead>
          <tr className="text-muted-foreground">
            <th className="text-left font-medium py-1"></th>
            <th className="text-right font-medium py-1">Hoje</th>
            <th className="text-right font-medium py-1">2027 <span className="font-normal">no preço atual</span></th>
            {temAlvo && (
              <th className="text-right font-medium py-1 pl-2 text-indigo-800 bg-indigo-50/70"
                title="Mesmo cálculo de 2027 refeito no preço novo: base, ICMS, CBS e IBS acompanham o preço; o crédito da compra não muda">
                2027 <span className="font-normal">{rotuloAlvo}</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {linhas.map(([label, hoje, futuro, noAlvo, alerta, alertaAlvo]) => (
            <tr key={label} className="border-t">
              <td className="py-1 text-muted-foreground">{label}</td>
              <td className="py-1 text-right font-mono">{hoje}</td>
              <td className={`py-1 text-right font-mono ${alerta ? 'text-red-600 font-semibold' : ''}`}>{futuro}</td>
              {temAlvo && (
                <td className={`py-1 pl-2 text-right font-mono bg-indigo-50/70 ${alertaAlvo ? 'text-red-600 font-semibold' : label === 'Preço' ? 'font-semibold text-indigo-800' : ''}`}>
                  {noAlvo}
                </td>
              )}
            </tr>
          ))}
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
export function CLDDetalhe({ idDadospro, codFilial, simulacao, precoNovo, layout = 'modal', onCarregado }: {
  idDadospro:   number;
  codFilial:    number;
  simulacao?:   GiroSimuladorCBSItem;
  precoNovo?:   number | null;        // preço novo marcado: 3ª coluna do comparativo 2027
  layout?:      'modal' | 'linha';
  onCarregado?: (cld: GiroProdutoCLD) => void;
}) {
  const path = `/api/giro/produto-cld${qs({ id_dadospro: String(idDadospro), cod_filial: String(codFilial) })}`;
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
      <Comparativo2027 s={simulacao} cld={cld} precoNovo={precoNovo} />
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
        ['ICMS',       fmt2(cld.aliquotas_custos.icms)],
        ['PIS',        fmt2(cld.aliquotas_custos.pis)],
        ['COFINS',     fmt2(cld.aliquotas_custos.cofins)],
        ['FCP',        fmt2(cld.aliquotas_custos.fcp)],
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
        ['CFOP', cld.nf.cfop || '—'],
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

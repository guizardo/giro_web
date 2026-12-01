'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  GiroSimuladorCBSItem, GiroSimuladorCBSTotais, GiroBeneficioCBS, CURVA_GIRO, GiroCenarioICMS,
  GiroSimAjuste, GiroSimPrecosResponse, GiroSecaoGrupos,
} from '@/types/giro';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { qs } from '@/lib/utils';
import { apiFetchClient } from '@/lib/apiFetchClient';
import { useGiroInfiniteList } from '@/hooks/useGiroInfiniteList';
import { downloadXlsx } from '@/lib/exportXlsx';
import {
  ChevronUp, ChevronDown, ChevronsUpDown, ChevronRight, SlidersHorizontal, X, Search,
  Loader2, Download, AlertTriangle, Play, CornerDownLeft, Send, CheckCheck, Store, Link2,
} from 'lucide-react';
import {
  AjusteStatus, EnviarPrecosModal, HistoricoAjusteModal, margemNoPreco, parsePreco,
} from './SimuladorAjustador';
import { SimuladorDetalheLinha } from './SimuladorDetalhe';

// Chaves de ordenação aceitas pelo backend ('' = padrão: benefício alterado
// primeiro, depois maior perda mensal).
type SortKey = '' | 'produto' | 'curva' | 'venda_30d' | 'preco' | 'margem_hoje' |
  'margem_2027' | 'variacao_perc' | 'impacto_mensal' | 'aliquota_cbs';
type SortDir = 'asc' | 'desc';
type FiltroBeneficio = '' | 'alterado' | GiroBeneficioCBS;
type FiltroAjuste = '' | 'marcados' | 'enviados' | 'alterados';

interface Parametros {
  aliquota:    string;
  ibsUf:       string;
  ibsMun:      string;
  cenario:     GiroCenarioICMS;
  credSimples: string;
  margemAlvo:  string;
  // Filial no Simples puro: alíquota efetiva do DAS (vazio = cadastro de filiais)
  // e % da partilha do DAS que vira CBS+IBS em 2027 (Anexo I faixas 1-5: 15,33 + 0,17).
  aliqDas:     string;
  partilha:    string;
}

interface Props {
  filialAtual: string;
}

const PAGE_SIZE = 1000; // cada página recalcula a filial no backend: páginas grandes = menos recálculos
const PARAM_PADRAO: Parametros = {
  aliquota: '11,3', ibsUf: '0,05', ibsMun: '0,05', cenario: 'base_icms',
  credSimples: '1,0', margemAlvo: '', aliqDas: '', partilha: '15,5',
};
const CENARIO_LABEL: Record<GiroCenarioICMS, string> = {
  base_icms: 'CBS/IBS na base do ICMS',
  fora_icms: 'CBS/IBS fora da base do ICMS',
};

const fmt2 = (v: number) => v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtPct = (v: number) => `${fmt2(v)}%`;
const toNum = (s: string) => s.trim().replace(',', '.');
const num = (s: string, padrao: number) => { const n = Number(toNum(s)); return Number.isFinite(n) && toNum(s) !== '' ? n : padrao; };

function CurvaBadge({ curva }: { curva: string }) {
  const meta = CURVA_GIRO[curva] ?? { label: curva, color: 'bg-gray-100 text-gray-700 border-gray-200' };
  return (
    <span className={`inline-flex items-center rounded border px-1.5 py-0.5 text-[10px] font-semibold ${meta.color}`}>
      {curva}
    </span>
  );
}

// Compacto: o texto completo fica no title
function BeneficioBadge({ beneficio }: { beneficio: GiroBeneficioCBS }) {
  const map: Record<GiroBeneficioCBS, [string, string, string]> = {
    perdeu:      ['Perdeu', 'Perdeu benefício', 'bg-red-100 text-red-700 border-red-200'],
    ganhou:      ['Ganhou', 'Ganhou benefício', 'bg-green-100 text-green-700 border-green-200'],
    sem_mudanca: ['—',      'Sem mudança',      'border-transparent text-gray-400'],
  };
  const [label, title, cls] = map[beneficio];
  return <span title={title} className={`inline-flex items-center rounded border px-1 py-0.5 text-[10px] font-semibold whitespace-nowrap ${cls}`}>{label}</span>;
}

function ClassTribCell({ item }: { item: GiroSimuladorCBSItem }) {
  if (item.sem_cclasstrib) {
    return (
      <span
        className="inline-flex items-center gap-0.5 rounded border border-amber-300 bg-amber-50 px-1 py-0.5 text-[10px] font-semibold text-amber-800 whitespace-nowrap"
        title="Produto e NCM sem cClassTrib cadastrado: calculado com alíquota cheia (000001)"
      >
        <AlertTriangle className="h-3 w-3" /> s/ class
      </span>
    );
  }
  return (
    <span className="font-mono text-[11px] whitespace-nowrap"
      title={`${item.tratamento_cbs}${item.reducao_cbs > 0 ? ` · redução ${item.reducao_cbs}%` : ''}${item.cclasstrib_do_ncm ? ' · cClassTrib do NCM' : ''}`}>
      {item.cclasstrib}
      {item.reducao_cbs > 0 && <sup className="ml-0.5 text-[9px] text-green-700">−{item.reducao_cbs}%</sup>}
      {item.cclasstrib_do_ncm && <sup className="ml-0.5 text-[9px] text-muted-foreground">N</sup>}
    </span>
  );
}

function MargemCell({ value, base }: { value: number; base?: number }) {
  const caiu = base !== undefined && value < base - 0.005;
  const subiu = base !== undefined && value > base + 0.005;
  const color = value < 0 ? 'text-red-600 font-semibold' : caiu ? 'text-red-600' : subiu ? 'text-green-700' : '';
  return <span className={`font-mono ${color}`}>{fmtPct(value)}</span>;
}

function SortIcon({ col, sortKey, sortDir }: { col: SortKey; sortKey: SortKey; sortDir: SortDir }) {
  if (col !== sortKey) return <ChevronsUpDown className="inline h-3 w-3 ml-1 text-muted-foreground/50" />;
  return sortDir === 'asc' ? <ChevronUp className="inline h-3 w-3 ml-1" /> : <ChevronDown className="inline h-3 w-3 ml-1" />;
}

function Th({ children, col, sortKey, sortDir, onSort, className = '', title }: {
  children: React.ReactNode; col?: SortKey; sortKey: SortKey; sortDir: SortDir;
  onSort: (k: SortKey) => void; className?: string; title?: string;
}) {
  if (!col) return <th title={title} className={`whitespace-nowrap font-medium py-1.5 px-1.5 border-b bg-white ${className}`}>{children}</th>;
  return (
    <th
      title={title}
      className={`cursor-pointer select-none hover:bg-muted/60 whitespace-nowrap font-medium py-1.5 px-1.5 border-b bg-white ${className}`}
      onClick={() => onSort(col)}
    >
      {children}<SortIcon col={col} sortKey={sortKey} sortDir={sortDir} />
    </th>
  );
}

// Detalhe do CBS+IBS a pagar (tooltip)
function tituloIva(item: GiroSimuladorCBSItem): string {
  if (item.cbs_valor == null) {
    return `Débito ${fmt2(item.cbs_debito)} − crédito ${fmt2(item.cbs_credito)} · alíquota efetiva ${fmtPct(item.aliquota_cbs_efetiva)}`;
  }
  return [
    `Base CBS/IBS ${fmt2(item.base_iva ?? 0)} · ICMS+FCP 2027 ${fmt2(item.icms_2027 ?? 0)}`,
    `Débito: CBS ${fmt2(item.cbs_valor)} (${fmtPct(item.aliquota_cbs_efetiva)}) + IBS ${fmt2(item.ibs_valor ?? 0)} (UF ${fmt2(item.ibs_uf ?? 0)} · Mun ${fmt2(item.ibs_mun ?? 0)})`,
    `Crédito da compra: CBS ${fmt2(item.credito_cbs ?? 0)} + IBS ${fmt2(item.credito_ibs ?? 0)}`,
    `A pagar ${fmt2(item.cbs_pagar)}`,
  ].join('\n');
}

export default function GiroSimuladorCBSView({ filialAtual }: Props) {
  // Parâmetros: edição local, só valem ao clicar em "Recalcular"
  const [paramEdit, setParamEdit] = useState<Parametros>(PARAM_PADRAO);
  const [param, setParam]         = useState<Parametros>(PARAM_PADRAO);

  const buscaInputRef = useRef<HTMLInputElement>(null);
  const [busca, setBusca]   = useState('');
  const [secao, setSecao]   = useState('');
  const [grupoId, setGrupoId] = useState('');
  const [curva, setCurva]   = useState('');
  const [beneficio, setBeneficio]       = useState<FiltroBeneficio>('');
  const [filtroAjuste, setFiltroAjuste] = useState<FiltroAjuste>('');
  const [soSemClass, setSoSemClass]     = useState(false);
  const [soPerdeMargem, setSoPerdeMargem] = useState(false);
  const [outrasLojas, setOutrasLojas]   = useState(false);
  const [showFilters, setShowFilters]   = useState(false);
  const [sortKey, setSortKey] = useState<SortKey>('');
  const [sortDir, setSortDir] = useState<SortDir>('asc');
  // Linha de detalhe aberta embaixo do produto: loja escolhida (clique no preço)
  const [expandido, setExpandido] = useState<{ id: number; filial: number } | null>(null);
  const [exportando, setExportando] = useState(false);
  const [secoes, setSecoes] = useState<GiroSecaoGrupos[] | null>(null);

  // Ajustador: texto digitado, rascunhos gravados nesta sessão (sobrepõem a lista)
  const [edits, setEdits]         = useState<Record<number, string>>({});
  const [rascLocal, setRascLocal] = useState<Record<number, GiroSimAjuste | null>>({});
  const [salvando, setSalvando]   = useState<Record<number, boolean>>({});
  const [msgAjuste, setMsgAjuste] = useState<{ tipo: 'erro' | 'ok'; texto: string } | null>(null);
  const [lote, setLote]           = useState(false);
  const [enviarAberto, setEnviarAberto] = useState(false);
  const [historico, setHistorico] = useState<GiroSimuladorCBSItem | null>(null);
  const [refresh, setRefresh]     = useState(0);
  // Tag "preço igual em todas as lojas": marcar/desmarcar numa loja marca todas
  const [precoIgual, setPrecoIgual] = useState(true);

  const consolidado = filialAtual === '0';
  const hasFilters = !!curva;
  const paramAlterado = JSON.stringify(paramEdit) !== JSON.stringify(param);

  useEffect(() => {
    apiFetchClient<{ secoes?: GiroSecaoGrupos[] }>('/api/giro/secoes-grupos')
      .then(r => setSecoes(r.secoes ?? []))
      .catch(() => setSecoes([]));
  }, []);

  const buildPath = useCallback((offset: number) => `/api/giro/simulador-cbs${qs({
    filial:           filialAtual,
    limit:            PAGE_SIZE,
    offset,
    aliquota_cbs:     toNum(param.aliquota) || undefined,
    aliquota_ibs_uf:  toNum(param.ibsUf) || undefined,
    aliquota_ibs_mun: toNum(param.ibsMun) || undefined,
    cenario:          param.cenario,
    credito_simples:  toNum(param.credSimples) || undefined,
    margem_alvo:      toNum(param.margemAlvo) || undefined,
    aliq_das:         toNum(param.aliqDas) || undefined,
    partilha_cbs:     toNum(param.partilha) || undefined,
    secao:            secao || undefined,
    grupo_id:         grupoId || undefined,
    curva:            curva || undefined,
    busca:            busca || undefined,
    beneficio:        beneficio || undefined,
    ajuste:           filtroAjuste || undefined,
    outras_filiais:   outrasLojas ? '1' : undefined,
    sem_cclasstrib:   soSemClass ? '1' : undefined,
    perde_margem:     soPerdeMargem ? '1' : undefined,
    order_by:         sortKey || undefined,
    order_dir:        sortKey ? sortDir : undefined,
  })}`, [filialAtual, param, secao, grupoId, curva, busca, beneficio, filtroAjuste, outrasLojas, soSemClass, soPerdeMargem, sortKey, sortDir]);

  // Mesmo produto em outra loja (linha de detalhe): mesmos parâmetros, filtrado pela busca
  const simPathFilial = useCallback((filial: number, buscaProduto: string) => `/api/giro/simulador-cbs${qs({
    filial,
    limit:            200,
    offset:           0,
    aliquota_cbs:     toNum(param.aliquota) || undefined,
    aliquota_ibs_uf:  toNum(param.ibsUf) || undefined,
    aliquota_ibs_mun: toNum(param.ibsMun) || undefined,
    cenario:          param.cenario,
    credito_simples:  toNum(param.credSimples) || undefined,
    margem_alvo:      toNum(param.margemAlvo) || undefined,
    aliq_das:         toNum(param.aliqDas) || undefined,
    partilha_cbs:     toNum(param.partilha) || undefined,
    busca:            buscaProduto,
  })}`, [param]);

  const resetKey = [filialAtual, JSON.stringify(param), secao, grupoId, curva, busca, beneficio, filtroAjuste,
    outrasLojas, soSemClass, soPerdeMargem, sortKey, sortDir, refresh].join('|');

  const { items, totais, loading, loadingMore, error, hasMore, scrollRef, sentinelRef, loadMore } =
    useGiroInfiniteList<GiroSimuladorCBSItem, GiroSimuladorCBSTotais>({
      buildPath, pageSize: PAGE_SIZE, resetKey, enabled: !consolidado,
    });

  // Lista recarregada: o que estava gravado localmente já veio do banco
  useEffect(() => { setRascLocal({}); setEdits({}); setExpandido(null); }, [resetKey]);

  const regimeSimples = !!totais?.regime_simples;
  const tabelaOk = !!totais?.ajustador_tabela_ok;
  // Liberado junto com o simulador; só aparece com o MVC que tem o ajustador
  const ajustador = totais?.ajustador_tabela_ok !== undefined;
  const podeEditar = ajustador && tabelaOk && !loading;
  // CONFIG.PRECOS_FILIAIS = 0: o Retaguarda só trabalha com preço igual em todas
  const precoUnicoConfig = (totais?.ajustador_precos_filiais ?? 0) === 0;
  const todasLojas = precoUnicoConfig || precoIgual;

  const rascunhoDe = useCallback((it: GiroSimuladorCBSItem): GiroSimAjuste | null =>
    it.id_dadospro in rascLocal ? rascLocal[it.id_dadospro] : (it.rascunho ?? null), [rascLocal]);

  // Marcados = total do backend + o que mudou nesta sessão
  const marcados = useMemo(() => {
    let n = totais?.ajuste_marcados ?? 0;
    for (const it of items) {
      if (!(it.id_dadospro in rascLocal)) continue;
      n += (rascLocal[it.id_dadospro] ? 1 : 0) - (it.rascunho ? 1 : 0);
    }
    return Math.max(0, n);
  }, [totais, items, rascLocal]);

  const grupos = useMemo(() => secoes?.find(s => String(s.codigo) === secao)?.grupos ?? [], [secoes, secao]);

  const toggleSort = (key: SortKey) => {
    if (key === sortKey) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else {
      setSortKey(key);
      setSortDir(key === 'produto' || key === 'curva' || key === 'impacto_mensal' || key === 'margem_2027' ? 'asc' : 'desc');
    }
  };

  // Grava (preço > 0) ou descarta (preço 0) rascunhos no GIRO_SIM_PRECO
  const gravar = useCallback(async (lista: { item: GiroSimuladorCBSItem; preco: number }[]) => {
    if (lista.length === 0) return;
    const ids = lista.map(l => l.item.id_dadospro);
    setSalvando(s => ({ ...s, ...Object.fromEntries(ids.map(id => [id, true])) }));
    setMsgAjuste(null);
    try {
      for (let i = 0; i < lista.length; i += 500) {
        const parte = lista.slice(i, i + 500);
        const resp = await apiFetchClient<GiroSimPrecosResponse>('/api/giro/simulador-cbs/precos', {
          method: 'POST',
          body: JSON.stringify({
            filial:           Number(filialAtual),
            cenario:          param.cenario,
            aliquota_cbs:     num(param.aliquota, 11.3),
            aliquota_ibs_uf:  num(param.ibsUf, 0.05),
            aliquota_ibs_mun: num(param.ibsMun, 0.05),
            margem_alvo:      toNum(param.margemAlvo) ? num(param.margemAlvo, 0) : null,
            todas_filiais:    todasLojas,   // marca (ou desmarca) o mesmo preço nas outras lojas
            itens: parte.map(({ item, preco }) => ({
              id_dadospro:    item.id_dadospro,
              cod_filial:     item.cod_filial,
              preco_novo:     preco,
              preco_sugerido: item.preco_sugerido,
              margem_hoje:    item.margem_hoje,
              margem_2027:    item.margem_2027,
              margem_nova:    preco > 0 ? margemNoPreco(item, preco) : null,
              cclasstrib:     item.cclasstrib,
            })),
          }),
        });
        if (!resp.ok) throw new Error(resp.erro || 'Falha ao gravar');
        const idSim = new Map((resp.itens ?? []).map(x => [x.id_dadospro, x.id]));
        const falhas = new Set((resp.erros ?? []).map(e => e.id_dadospro));
        const agora = new Date().toISOString();
        setRascLocal(r => {
          const novo = { ...r };
          for (const { item, preco } of parte) {
            if (falhas.has(item.id_dadospro)) continue;
            novo[item.id_dadospro] = preco > 0 ? {
              id: idSim.get(item.id_dadospro) ?? 0, situacao: 'R', preco_novo: preco,
              preco_sugerido: item.preco_sugerido ?? 0, margem_nova: margemNoPreco(item, preco) ?? 0,
              preco_simulado: item.preco, data_hora: agora, usuario: 0, data_envio: null,
              usuario_envio: 0, circular_digito: 0, filial_origem: Number(filialAtual),
            } : null;
          }
          return novo;
        });
        setEdits(e => {
          const novo = { ...e };
          for (const { item } of parte) if (!falhas.has(item.id_dadospro)) delete novo[item.id_dadospro];
          return novo;
        });
        if (resp.erros?.length) {
          setMsgAjuste({ tipo: 'erro', texto: resp.erros.map(e => `${e.id_dadospro}: ${e.erro}`).join(' · ') });
        } else if (todasLojas && resp.todas_filiais === undefined) {
          setMsgAjuste({ tipo: 'erro', texto: 'O servidor da empresa ainda não marca o preço nas outras lojas (atualizar o MVC). A marcação ficou só nesta loja.' });
        }
      }
    } catch (e) {
      setMsgAjuste({ tipo: 'erro', texto: e instanceof Error ? e.message : String(e) });
    } finally {
      setSalvando(s => { const n = { ...s }; for (const id of ids) delete n[id]; return n; });
    }
  }, [filialAtual, param, todasLojas]);

  const confirmarEdicao = (item: GiroSimuladorCBSItem) => {
    const texto = edits[item.id_dadospro];
    if (texto === undefined) return;
    const rasc = rascunhoDe(item);
    const preco = texto.trim() === '' ? 0 : parsePreco(texto);
    if (preco == null || preco < 0) {
      setMsgAjuste({ tipo: 'erro', texto: `Preço inválido: ${texto}` });
      return;
    }
    if ((preco === 0 && !rasc) || (rasc && Math.abs(rasc.preco_novo - preco) < 0.005)) {
      setEdits(e => { const n = { ...e }; delete n[item.id_dadospro]; return n; });
      return;
    }
    gravar([{ item, preco }]);
  };

  const marcarSugeridos = async () => {
    const alvo = items.filter(it => it.preco_sugerido != null && !rascunhoDe(it)
      && Math.abs((it.preco_sugerido ?? 0) - it.preco) >= 0.005);
    if (alvo.length === 0) { setMsgAjuste({ tipo: 'ok', texto: 'Nenhum produto carregado com preço sugerido diferente do atual e sem marcação.' }); return; }
    if (!window.confirm(`Marcar o preço sugerido como preço novo em ${alvo.length} produto(s) carregado(s)?\nNada é enviado ao Retaguarda até clicar em "Enviar".`)) return;
    setLote(true);
    await gravar(alvo.map(item => ({ item, preco: item.preco_sugerido as number })));
    setLote(false);
  };

  const desmarcarCarregados = async () => {
    const alvo = items.filter(it => rascunhoDe(it));
    if (alvo.length === 0) return;
    if (!window.confirm(`Descartar a marcação de ${alvo.length} produto(s) carregado(s)?`)) return;
    setLote(true);
    await gravar(alvo.map(item => ({ item, preco: 0 })));
    setLote(false);
  };

  // Exportação: carrega todas as páginas e gera o Excel com os parâmetros usados
  useEffect(() => {
    if (!exportando || loading || loadingMore) return;
    if (hasMore) { loadMore(); return; }
    const headers = [
      'Código', 'Produto', 'Seção', 'Grupo', 'Curva', 'Venda 30d', 'Preço atual', 'Custo',
      'cClassTrib', 'Tratamento CBS/IBS', 'Sem cClassTrib (alíq. cheia)', 'Redução (%)', 'Alíq. CBS efetiva (%)', 'Alíq. IBS efetiva (%)',
      'Custo CLD hoje', 'Margem hoje (%)', 'PIS+COFINS a pagar',
      'Base CBS/IBS', 'CBS débito', 'IBS débito', 'ICMS+FCP 2027', 'Crédito CBS', 'Crédito IBS', 'CBS+IBS a pagar',
      'Custo CLD 2027', 'Margem 2027 (%)', 'Preço sugerido', 'Variação (R$)', 'Variação (%)',
      'Impacto mensal (R$)', 'Benefício', 'Fornecedor Simples',
      ...(ajustador ? ['Preço novo', 'Margem nova (%)', 'Situação ajuste'] : []),
    ];
    const rows = items.map(d => {
      const rasc = rascunhoDe(d);
      const situacao = d.alterado_retaguarda ? 'Alterado no Retaguarda' : rasc ? 'Marcado'
        : d.envio ? (d.envio.situacao === 'F' ? 'Enviado p/ fila' : 'Trocado') : '';
      return [
        d.cod_pro, d.produto, d.secao, d.grupo, d.curva, d.venda_30d, d.preco, d.custo,
        d.cclasstrib, d.tratamento_cbs, d.sem_cclasstrib ? 'Sim' : 'Não', d.reducao_cbs, d.aliquota_cbs_efetiva, d.aliquota_ibs_efetiva ?? '',
        d.custo_cld_hoje, d.margem_hoje, d.pis_cofins_pagar,
        d.base_iva ?? '', d.cbs_valor ?? d.cbs_debito, d.ibs_valor ?? '', d.icms_2027 ?? '', d.credito_cbs ?? d.cbs_credito, d.credito_ibs ?? '', d.cbs_pagar,
        d.custo_cld_2027, d.margem_2027, d.preco_sugerido, d.variacao_valor, d.variacao_perc,
        d.impacto_mensal, d.beneficio, d.fornecedor_simples ? 'Sim' : 'Não',
        ...(ajustador ? [rasc?.preco_novo ?? '', rasc ? (margemNoPreco(d, rasc.preco_novo) ?? '') : '', situacao] : []),
      ];
    });
    rows.push(
      [],
      [`Parâmetros: CBS ${param.aliquota}% · IBS UF ${param.ibsUf}% + Mun ${param.ibsMun}% · ${CENARIO_LABEL[param.cenario]} · crédito Simples ${param.credSimples}% · ${param.margemAlvo ? `margem-alvo ${param.margemAlvo}%` : 'mantém margem atual'} · filial ${filialAtual}`],
    );
    downloadXlsx(`simulador_cbs_ibs_2027_filial_${filialAtual}.xlsx`, headers, rows, 'Simulador CBS IBS');
    setExportando(false);
  }, [exportando, hasMore, loading, loadingMore, items, filialAtual, param, loadMore, ajustador, rascunhoDe]);

  if (consolidado) {
    return (
      <div className="h-full flex items-center justify-center p-8 text-sm text-muted-foreground text-center">
        O simulador usa o preço e o custo de cada filial.<br />Selecione uma filial (não o consolidado) para simular.
      </div>
    );
  }

  if (error) return <div className="h-full flex items-center justify-center text-destructive text-sm p-8">{error}</div>;

  const t = totais;
  const kpis: { label: string; value: string; color: string; onClick?: () => void; ativo?: boolean }[] = [
    { label: 'Produtos', value: t ? String(t.produtos) : '—', color: 'text-foreground' },
    { label: 'Perdem margem', value: t ? String(t.perdem_margem) : '—', color: 'text-red-600',
      onClick: () => setSoPerdeMargem(v => !v), ativo: soPerdeMargem },
    { label: regimeSimples ? 'Monofásicos (perdem segregação)' : 'Perderam benefício',
      value: t ? String(t.perderam_beneficio) : '—', color: 'text-red-700',
      onClick: () => setBeneficio(b => b === 'perdeu' ? '' : 'perdeu'), ativo: beneficio === 'perdeu' },
    // No Simples puro a redução/cesta básica não reduz o DAS: não há ganho nem cClassTrib a conferir
    ...(!regimeSimples ? [
      { label: 'Ganharam benefício', value: t ? String(t.ganharam_beneficio) : '—', color: 'text-green-700',
        onClick: () => setBeneficio(b => b === 'ganhou' ? '' : 'ganhou'), ativo: beneficio === 'ganhou' },
      { label: 'Sem cClassTrib (alíq. cheia)', value: t ? String(t.sem_cclasstrib) : '—', color: 'text-amber-600',
        onClick: () => setSoSemClass(v => !v), ativo: soSemClass },
      { label: 'Comprados de Simples', value: t ? String(t.fornecedor_simples) : '—', color: 'text-indigo-600' },
    ] : []),
    { label: 'Impacto mensal no lucro', value: t ? `R$ ${fmt2(t.impacto_mensal)}` : '—',
      color: t && t.impacto_mensal < 0 ? 'text-red-600' : 'text-green-700' },
    { label: 'Reajuste médio (pond. venda)',
      value: t?.reajuste_medio_ponderado != null ? fmtPct(t.reajuste_medio_ponderado) : '—', color: 'text-foreground' },
  ];

  const colSpan = 13 + (ajustador ? 3 : 0);
  const abrirDetalhe = (id: number, filial: number) =>
    setExpandido(e => e && e.id === id && e.filial === filial ? null : { id, filial });

  return (
    <div className="h-full flex flex-col gap-3 p-4 overflow-hidden">
      <div className="shrink-0">
        <h1 className="text-xl font-bold tracking-tight">Simulador CBS/IBS 2027</h1>
        <p className="text-muted-foreground text-sm">
          {loading ? 'Calculando...' : `${items.length} de ${t?.produtos ?? 0} produtos`}
          {' · '}Filial {filialAtual}
          {' · '}{regimeSimples
            ? 'Simples Nacional (DAS): PIS/COFINS da partilha viram CBS+IBS, sem segregação de monofásicos'
            : `PIS/COFINS substituídos por CBS ${param.aliquota}% + IBS ${param.ibsUf}% UF + ${param.ibsMun}% Mun · ${CENARIO_LABEL[param.cenario]} · crédito de CBS/IBS na compra`}
        </p>
      </div>

      {/* Parâmetros da simulação */}
      <div className="shrink-0 rounded-lg border bg-muted/30 p-3 flex flex-wrap items-end gap-3">
        {regimeSimples ? (
          <>
            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground" title="Alíquota efetiva do DAS com ICMS, PIS e COFINS. Vazio = a do cadastro de filiais do Retaguarda.">Alíquota do DAS (%)</span>
              <Input placeholder={t?.simples_aliq_cheia != null ? fmt2(t.simples_aliq_cheia) : 'do cadastro'} value={paramEdit.aliqDas}
                onChange={e => setParamEdit(p => ({ ...p, aliqDas: e.target.value }))} className="w-28 h-9 bg-background" />
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground" title="Parte do DAS que vira CBS + IBS em 2027 (Anexo I, faixas 1 a 5: 15,33% + 0,17%; faixa 6: 34,02%)">Partilha CBS+IBS no DAS (%)</span>
              <Input value={paramEdit.partilha} onChange={e => setParamEdit(p => ({ ...p, partilha: e.target.value }))} className="w-24 h-9 bg-background" />
            </div>
          </>
        ) : (
          <>
            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">CBS (%)</span>
              <Input value={paramEdit.aliquota} onChange={e => setParamEdit(p => ({ ...p, aliquota: e.target.value }))} className="w-20 h-9 bg-background" />
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground" title="IBS estadual (teste em 2027)">IBS UF (%)</span>
              <Input value={paramEdit.ibsUf} onChange={e => setParamEdit(p => ({ ...p, ibsUf: e.target.value }))} className="w-20 h-9 bg-background" />
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground" title="IBS municipal (teste em 2027)">IBS Mun (%)</span>
              <Input value={paramEdit.ibsMun} onChange={e => setParamEdit(p => ({ ...p, ibsMun: e.target.value }))} className="w-20 h-9 bg-background" />
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground" title="Na base do ICMS (tese das SEFAZ): ICMS sobre o preço cheio. Fora da base: ICMS sobre preço − CBS − IBS.">ICMS</span>
              <Select value={paramEdit.cenario} onValueChange={(v) => setParamEdit(p => ({ ...p, cenario: v === 'fora_icms' ? 'fora_icms' : 'base_icms' }))}>
                <SelectTrigger className="w-60 h-9 bg-background"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="base_icms">{CENARIO_LABEL.base_icms} (padrão)</SelectItem>
                  <SelectItem value="fora_icms">{CENARIO_LABEL.fora_icms}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground" title="Crédito de CBS/IBS sobre o valor da compra quando o fornecedor é do Simples (pago no DAS)">Crédito fornec. Simples (%)</span>
              <Input value={paramEdit.credSimples} onChange={e => setParamEdit(p => ({ ...p, credSimples: e.target.value }))} className="w-24 h-9 bg-background" />
            </div>
          </>
        )}
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">Margem-alvo (%)</span>
          <Input placeholder="manter atual" value={paramEdit.margemAlvo} onChange={e => setParamEdit(p => ({ ...p, margemAlvo: e.target.value }))} className="w-28 h-9 bg-background" />
        </div>
        <button
          onClick={() => setParam(paramEdit)}
          disabled={loading || !paramAlterado}
          className="inline-flex items-center gap-2 h-9 px-3 text-sm rounded-md bg-primary text-primary-foreground disabled:opacity-50"
        >
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
          Recalcular
        </button>
        {JSON.stringify(paramEdit) !== JSON.stringify(PARAM_PADRAO) && (
          <button onClick={() => { setParamEdit(PARAM_PADRAO); setParam(PARAM_PADRAO); }} className="h-9 px-2 text-xs text-muted-foreground hover:text-foreground">
            Restaurar padrão
          </button>
        )}
      </div>

      {regimeSimples && (
        <div className="shrink-0 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 space-y-0.5">
          <p className="font-semibold">Filial no Simples Nacional (DAS) — Simples híbrido ainda não simulado.</p>
          <p>
            Hoje os produtos com CST de PIS/COFINS 04, 05 e 06 têm a receita segregada no PGDAS e não pagam a parte de PIS/COFINS do DAS.
            Em 2027 essa segregação acaba: a parte de CBS+IBS ({t?.simples_partilha_cbs != null ? fmt2(t.simples_partilha_cbs) : '15,50'}% do DAS) incide sobre todos os produtos,
            e cesta básica / redução da CBS não reduzem o DAS.
          </p>
          {t?.simples_aliq_cheia != null && (
            <p className="text-amber-800">
              Alíquotas do DAS usadas: cheia {fmt2(t.simples_aliq_cheia)}% · sem PIS/COFINS {fmt2(t.simples_aliq_sem_piscof ?? 0)}% ·
              {' '}sem ICMS {fmt2(t.simples_aliq_sem_icms ?? 0)}% · sem ICMS e PIS/COFINS {fmt2(t.simples_aliq_sem_ambos ?? 0)}%
              {t.simples_aliq_cheia <= 0 && ' — alíquota do DAS não cadastrada na filial: informe acima.'}
            </p>
          )}
        </div>
      )}
      {!regimeSimples && !!t?.sem_cclasstrib && (
        <div className="shrink-0 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {t.sem_cclasstrib} {t.sem_cclasstrib === 1 ? 'item está' : 'itens estão'} sem cClassTrib no produto e no NCM e {t.sem_cclasstrib === 1 ? 'foi calculado' : 'foram calculados'} com alíquota cheia de CBS/IBS.
          <button onClick={() => setSoSemClass(v => !v)} className="underline">{soSemClass ? 'Mostrar todos' : 'Ver itens'}</button>
        </div>
      )}

      {/* Ajustador de preço */}
      {ajustador && (
        <div className={`shrink-0 rounded-lg border px-3 py-2 text-xs flex flex-wrap items-center gap-3 ${tabelaOk ? 'border-indigo-200 bg-indigo-50/60' : 'border-amber-300 bg-amber-50 text-amber-900'}`}>
          {!tabelaOk ? (
            <span className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              Ajustador de preço indisponível: o banco do Retaguarda ainda não tem a tabela GIRO_SIM_PRECO (script de atualização do banco).
            </span>
          ) : (
            <>
              <span className="font-semibold text-indigo-900">Ajustador de preço</span>
              <span className="text-indigo-900/80">
                {t?.ajustador_destino === 'direto'
                  ? 'Envio troca o preço direto no cadastro do produto'
                  : 'Envio coloca o preço na Lista de Atualização de Preço do Retaguarda'}
              </span>
              <button
                onClick={() => !precoUnicoConfig && setPrecoIgual(v => !v)}
                disabled={precoUnicoConfig}
                title={precoUnicoConfig
                  ? 'O Retaguarda está configurado com o mesmo preço em todas as filiais (CONFIG.PRECOS_FILIAIS = 0)'
                  : todasLojas
                  ? 'Ligado: o preço marcado (ou desmarcado) nesta loja vale para todas as lojas e o envio troca em todas. Clique para trabalhar só nesta loja.'
                  : 'Desligado: a marcação e o envio valem só para esta loja. Clique para usar o mesmo preço em todas as lojas.'}
                className={`inline-flex items-center gap-1 h-7 px-2 rounded-full border font-semibold ${todasLojas
                  ? 'border-indigo-600 bg-indigo-600 text-white'
                  : 'border-indigo-300 bg-white text-indigo-800 hover:bg-indigo-100'} ${precoUnicoConfig ? 'cursor-default' : ''}`}>
                <Link2 className="h-3.5 w-3.5" />
                {todasLojas ? 'Preço igual em todas as lojas' : `Preço só da loja ${filialAtual}`}
              </button>
              <span className="inline-flex rounded-md border border-indigo-200 overflow-hidden bg-white">
                {([['', 'Todos'], ['marcados', `Marcados (${marcados})`], ['enviados', `Enviados (${t?.ajuste_enviados ?? 0})`],
                   ['alterados', `Alterados no Retaguarda (${t?.ajuste_alterados ?? 0})`]] as [FiltroAjuste, string][]).map(([v, label]) => (
                  <button key={v || 'todos'} onClick={() => setFiltroAjuste(v)}
                    className={`h-7 px-2 border-r last:border-0 ${filtroAjuste === v ? 'bg-indigo-600 text-white' : v === 'alterados' && (t?.ajuste_alterados ?? 0) > 0 ? 'text-red-700' : 'text-muted-foreground hover:text-foreground'}`}>
                    {label}
                  </button>
                ))}
              </span>
              <span className="ml-auto flex items-center gap-2">
                <button onClick={marcarSugeridos} disabled={!podeEditar || lote}
                  title="Usa o preço sugerido como preço novo nos produtos carregados (filtre por seção/grupo antes)"
                  className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-indigo-300 bg-white text-indigo-800 hover:bg-indigo-100 disabled:opacity-50">
                  {lote ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCheck className="h-3.5 w-3.5" />} Marcar sugeridos
                </button>
                <button onClick={desmarcarCarregados} disabled={!podeEditar || lote}
                  className="h-8 px-2 rounded-md text-muted-foreground hover:text-foreground disabled:opacity-50">
                  Desmarcar carregados
                </button>
                <button onClick={() => setEnviarAberto(true)} disabled={!podeEditar || lote || marcados === 0}
                  className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">
                  <Send className="h-3.5 w-3.5" /> Enviar marcados ({marcados})
                </button>
              </span>
            </>
          )}
        </div>
      )}
      {msgAjuste && (
        <div className={`shrink-0 rounded-lg border px-3 py-2 text-xs flex items-center gap-2 ${msgAjuste.tipo === 'erro' ? 'border-red-300 bg-red-50 text-red-800' : 'border-green-300 bg-green-50 text-green-800'}`}>
          {msgAjuste.tipo === 'erro' && <AlertTriangle className="h-4 w-4 shrink-0" />}
          <span className="flex-1">{msgAjuste.texto}</span>
          <button onClick={() => setMsgAjuste(null)}><X className="h-3.5 w-3.5" /></button>
        </div>
      )}

      {/* KPIs (os clicáveis filtram a lista) */}
      <div className="grid grid-cols-2 md:grid-cols-4 xl:grid-cols-8 gap-2 shrink-0">
        {kpis.map(({ label, value, color, onClick, ativo }) => (
          <Card
            key={label}
            onClick={onClick}
            className={`${onClick ? 'cursor-pointer hover:bg-muted/40' : ''} ${ativo ? 'ring-2 ring-primary' : ''}`}
          >
            <CardHeader className="pb-0 pt-2 px-3">
              <CardTitle className="text-[11px] text-muted-foreground font-medium">{label}</CardTitle>
            </CardHeader>
            <CardContent className="px-3 pb-2">
              <p className={`text-lg font-bold ${color}`}>{value}</p>
            </CardContent>
          </Card>
        ))}
      </div>

      {/* Busca, seção/grupo, benefício, filtros, exportar */}
      <div className="flex flex-wrap items-center gap-3 shrink-0">
        <form onSubmit={(e) => { e.preventDefault(); setBusca((buscaInputRef.current?.value ?? '').trim()); }} className="flex items-center gap-2">
          <input
            ref={buscaInputRef}
            placeholder="Produto / seção / grupo / código..."
            className="h-9 w-56 rounded-lg border border-input bg-transparent px-2.5 py-1 text-sm uppercase outline-none placeholder:text-muted-foreground placeholder:normal-case focus-visible:border-ring"
          />
          <button type="submit" disabled={loading} className="inline-flex items-center gap-1.5 h-9 px-3 text-sm border rounded-md text-muted-foreground hover:text-foreground disabled:opacity-50">
            <Search className="h-4 w-4" /> Aplicar
          </button>
          {busca && (
            <button type="button" onClick={() => { if (buscaInputRef.current) buscaInputRef.current.value = ''; setBusca(''); }} className="text-muted-foreground hover:text-foreground">
              <X className="h-4 w-4" />
            </button>
          )}
        </form>

        {!!secoes?.length && (
          <div className="flex items-center gap-2">
            <Select value={secao || 'all'} onValueChange={(v) => { setSecao(!v || v === 'all' ? '' : v); setGrupoId(''); }}>
              <SelectTrigger className="w-52 h-9"><SelectValue placeholder="Seção" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todas as seções</SelectItem>
                {secoes.map(s => <SelectItem key={s.codigo} value={String(s.codigo)}>{s.descricao || `Seção ${s.codigo}`}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={grupoId || 'all'} onValueChange={(v) => setGrupoId(!v || v === 'all' ? '' : v)} disabled={!secao || grupos.length === 0}>
              <SelectTrigger className="w-48 h-9"><SelectValue placeholder="Grupo" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todos os grupos</SelectItem>
                {grupos.map(g => <SelectItem key={g.id} value={g.id}>{g.descricao || `Grupo ${g.grupo}`}</SelectItem>)}
              </SelectContent>
            </Select>
            {(secao || grupoId) && (
              <button onClick={() => { setSecao(''); setGrupoId(''); }} className="text-muted-foreground hover:text-foreground" title="Limpar seção/grupo">
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        )}

        <div className="inline-flex rounded-md border overflow-hidden text-xs">
          {([['', 'Todos'], ['alterado', 'Benefício alterado'], ['perdeu', 'Perdeu'], ['ganhou', 'Ganhou']] as [FiltroBeneficio, string][]).map(([v, label]) => (
            <button
              key={v || 'todos'}
              onClick={() => setBeneficio(v)}
              className={`h-9 px-3 border-r last:border-0 ${beneficio === v ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}
            >
              {label}
            </button>
          ))}
        </div>

        <label className="inline-flex items-center gap-1.5 h-9 px-2 text-xs border rounded-md cursor-pointer select-none text-muted-foreground hover:text-foreground"
          title="Mostra, abaixo de cada produto, o preço dele nas outras filiais">
          <input type="checkbox" checked={outrasLojas} onChange={e => setOutrasLojas(e.target.checked)} />
          <Store className="h-3.5 w-3.5" /> Preços das outras lojas
        </label>

        <button
          onClick={() => setShowFilters(v => !v)}
          className={`inline-flex items-center gap-2 h-9 px-3 text-sm border rounded-md ${showFilters || hasFilters ? 'bg-primary text-primary-foreground border-primary' : 'text-muted-foreground hover:text-foreground'}`}
        >
          <SlidersHorizontal className="h-4 w-4" /> Filtros
        </button>
        <button
          onClick={() => setExportando(true)}
          disabled={exportando || loading}
          className="inline-flex items-center gap-2 h-9 px-3 text-sm border rounded-md text-muted-foreground hover:text-foreground disabled:opacity-50"
        >
          {exportando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
          Exportar Excel
        </button>
      </div>

      {showFilters && (
        <div className="rounded-lg border bg-muted/30 p-3 shrink-0 flex flex-wrap gap-3 items-end">
          {secoes !== null && secoes.length === 0 && (
            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">Seção (código)</span>
              <Input key={`s${secao}`} defaultValue={secao} className="w-32 h-9 bg-background"
                onBlur={(e) => setSecao(e.target.value.trim())}
                onKeyDown={(e) => { if (e.key === 'Enter') setSecao((e.target as HTMLInputElement).value.trim()); }} />
            </div>
          )}
          <div className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">Curva</span>
            <Select value={curva || 'all'} onValueChange={(v) => setCurva(!v || v === 'all' ? '' : v)}>
              <SelectTrigger className="w-36 h-9 bg-background"><SelectValue placeholder="Curva" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todas</SelectItem>
                {['A', 'B', 'C', 'D', 'E'].map(c => <SelectItem key={c} value={c}>{c} — {CURVA_GIRO[c]?.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          {hasFilters && (
            <button onClick={() => setCurva('')} className="h-9 px-3 text-xs text-destructive border border-destructive/30 rounded-md">
              Limpar filtros
            </button>
          )}
        </div>
      )}

      {/* Tabela */}
      <Card className="flex-1 min-h-0 overflow-hidden py-0">
        <div ref={scrollRef} className="h-full overflow-auto">
          <table className="w-full text-xs border-separate border-spacing-0">
            <thead className="sticky top-0 z-10 bg-white">
              <tr>
                <Th col="produto" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-left min-w-[200px]">Produto</Th>
                <Th col="curva" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-left" title="Curva de giro">Cv</Th>
                <Th col="aliquota_cbs" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-left">{regimeSimples ? 'CST' : 'cClass'}</Th>
                <Th sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-left" title="Benefício de CBS/IBS em 2027 comparado com o PIS/COFINS de hoje">Benef.</Th>
                <Th col="venda_30d" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-right" title="Venda dos últimos 30 dias">Vd 30d</Th>
                <Th col="preco" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-right" title="Preço da loja. Clique no preço para ver o cálculo completo embaixo do produto.">Preço</Th>
                <Th col="margem_hoje" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-right border-l" title="Margem CLD hoje">Mg hoje</Th>
                <Th sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-right" title={regimeSimples ? 'PIS/COFINS no DAS' : 'PIS + COFINS a pagar'}>PIS/COF</Th>
                <Th sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-right border-l"
                  title={regimeSimples ? 'CBS + IBS no DAS' : 'Débito de CBS + IBS na venda menos o crédito da última compra'}>CBS+IBS</Th>
                <Th col="margem_2027" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-right" title="Margem CLD 2027 no preço atual">Mg 2027</Th>
                <Th sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-right border-l" title="Preço que mantém a margem (ou atinge a margem-alvo), arredondado para cima no centavo">Sugerido</Th>
                <Th col="variacao_perc" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-right" title="Variação do preço sugerido sobre o atual">Var.</Th>
                {ajustador && (
                  <>
                    <Th sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-right border-l bg-indigo-50/60" title="Preço que será enviado ao Retaguarda. Enter grava; vazio desmarca.">Preço novo</Th>
                    <Th sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-right bg-indigo-50/60" title="Margem 2027 no preço novo">Mg nova</Th>
                    <Th sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-left bg-indigo-50/60">Ajuste</Th>
                  </>
                )}
                <Th col="impacto_mensal" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-right border-l" title="Impacto mensal no lucro (venda 30d × diferença de lucro)">Impacto</Th>
              </tr>
            </thead>
            <tbody>
              {items.length === 0 ? (
                <tr><td colSpan={colSpan} className="text-center text-muted-foreground py-12">{loading ? 'Calculando...' : 'Nenhum produto encontrado'}</td></tr>
              ) : items.map((item) => {
                const rasc = rascunhoDe(item);
                const texto = edits[item.id_dadospro];
                const precoTela = texto !== undefined ? parsePreco(texto) : rasc?.preco_novo ?? null;
                const margemNova = precoTela != null && precoTela > 0 ? margemNoPreco(item, precoTela) : null;
                const lojas = (item.precos_filiais ?? []).map(f => ({ filial: f.filial, preco: f.preco }));
                const outras = lojas.filter(f => String(f.filial) !== filialAtual);
                const aberto = expandido?.id === item.id_dadospro ? expandido : null;
                const td = 'py-1 px-1.5 border-b';
                return (
                <Fragment key={item.id_dadospro}>
                <tr className={`hover:bg-muted/40 ${aberto ? 'bg-indigo-50/60' : item.alterado_retaguarda ? 'bg-red-50/70' : item.beneficio === 'perdeu' ? 'bg-red-50/50' : item.beneficio === 'ganhou' ? 'bg-green-50/50' : ''}`}>
                  <td className={`${td} font-medium max-w-[280px]`} title={`${item.cod_pro ? item.cod_pro + ' · ' : ''}${item.produto} · ${item.secao} · ${item.grupo}`}>
                    <div className="truncate">
                      {item.cod_pro && <span className="mr-1 font-mono font-normal text-[10px] text-muted-foreground">{item.cod_pro}</span>}
                      {item.produto}
                      {item.fornecedor_simples && (
                        <span className="ml-1 rounded bg-indigo-50 border border-indigo-200 px-1 text-[9px] font-semibold text-indigo-700" title="Última compra de fornecedor do Simples: crédito de CBS/IBS reduzido">SN</span>
                      )}
                    </div>
                    {outrasLojas && outras.length > 0 && (
                      <div className="mt-0.5 flex flex-wrap gap-1 font-normal">
                        {outras.map(f => {
                          const diferente = Math.abs(f.preco - item.preco) >= 0.005;
                          const sel = aberto?.filial === f.filial;
                          return (
                            <button key={f.filial} onClick={() => abrirDetalhe(item.id_dadospro, f.filial)}
                              title={`Loja ${f.filial}: preço ${fmt2(f.preco)} · clique para ver o cálculo desta loja`}
                              className={`rounded border px-1 font-mono text-[10px] ${sel ? 'border-indigo-600 bg-indigo-600 text-white'
                                : diferente ? 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100' : 'border-gray-200 text-muted-foreground hover:bg-muted'}`}>
                              L{f.filial} {fmt2(f.preco)}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </td>
                  <td className={td}><CurvaBadge curva={item.curva} /></td>
                  <td className={td}>
                    {regimeSimples ? (
                      <span className="font-mono text-[11px] whitespace-nowrap" title={`DAS hoje ${fmtPct(item.aliq_das_hoje ?? 0)} → 2027 ${fmtPct(item.aliq_das_2027 ?? 0)}${item.simples_icms_st ? ' · ICMS-ST' : ''}${item.simples_monofasico ? ' · monofásico' : ''}`}>
                        {item.cst_pis || '—'}
                        {item.simples_monofasico && <span className="ml-1 rounded bg-red-50 border border-red-200 px-0.5 text-[9px] font-semibold text-red-700">MONO</span>}
                        {item.simples_icms_st && <span className="ml-1 text-muted-foreground">ST</span>}
                      </span>
                    ) : <ClassTribCell item={item} />}
                  </td>
                  <td className={td}><BeneficioBadge beneficio={item.beneficio} /></td>
                  <td className={`${td} text-right font-mono`}>{fmt2(item.venda_30d)}</td>
                  <td className={`${td} text-right`}>
                    <button onClick={() => abrirDetalhe(item.id_dadospro, Number(filialAtual))}
                      title="Ver o cálculo completo embaixo do produto"
                      className={`inline-flex items-center gap-0.5 rounded px-1 font-mono hover:bg-indigo-100 hover:text-indigo-900 ${aberto?.filial === Number(filialAtual) ? 'bg-indigo-600 text-white hover:bg-indigo-700 hover:text-white' : 'text-indigo-900 underline decoration-dotted underline-offset-2'}`}>
                      <ChevronRight className={`h-3 w-3 transition-transform ${aberto ? 'rotate-90' : ''}`} />
                      {fmt2(item.preco)}
                    </button>
                  </td>
                  <td className={`${td} text-right border-l`}><MargemCell value={item.margem_hoje} /></td>
                  <td className={`${td} text-right font-mono text-muted-foreground`}>{fmt2(item.pis_cofins_pagar)}</td>
                  <td className={`${td} text-right font-mono border-l whitespace-pre-line`} title={tituloIva(item)}>
                    {fmt2(item.cbs_pagar)}
                  </td>
                  <td className={`${td} text-right`}><MargemCell value={item.margem_2027} base={item.margem_hoje} /></td>
                  <td className={`${td} text-right font-mono font-semibold border-l`}>{item.preco_sugerido != null ? fmt2(item.preco_sugerido) : '—'}</td>
                  <td className={`${td} text-right font-mono ${(item.variacao_perc ?? 0) > 0.005 ? 'text-red-600' : (item.variacao_perc ?? 0) < -0.005 ? 'text-green-700' : ''}`}>
                    {item.variacao_perc != null ? `${item.variacao_perc > 0 ? '+' : ''}${fmtPct(item.variacao_perc)}` : '—'}
                  </td>
                  {ajustador && (
                    <>
                      <td className="py-0.5 px-1.5 border-b border-l bg-indigo-50/30">
                        <div className="flex items-center justify-end gap-0.5">
                          <input
                            value={texto ?? (rasc ? fmt2(rasc.preco_novo) : '')}
                            placeholder={item.preco_sugerido != null ? fmt2(item.preco_sugerido) : ''}
                            disabled={!podeEditar || !!salvando[item.id_dadospro]}
                            onChange={e => setEdits(ed => ({ ...ed, [item.id_dadospro]: e.target.value }))}
                            onBlur={() => confirmarEdicao(item)}
                            onKeyDown={e => {
                              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                              if (e.key === 'Escape') setEdits(ed => { const n = { ...ed }; delete n[item.id_dadospro]; return n; });
                            }}
                            className={`w-[4.5rem] h-6 rounded border px-1 text-right font-mono text-xs bg-white outline-none focus:border-indigo-500 disabled:opacity-60 ${rasc ? 'border-indigo-400 font-semibold' : 'border-input'}`}
                          />
                          {salvando[item.id_dadospro] ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
                          ) : item.preco_sugerido != null && !rasc ? (
                            <button title={todasLojas ? 'Usar o preço sugerido (em todas as lojas)' : 'Usar o preço sugerido'} disabled={!podeEditar}
                              onClick={() => gravar([{ item, preco: item.preco_sugerido as number }])}
                              className="h-5 w-5 inline-flex items-center justify-center rounded text-indigo-700 hover:bg-indigo-100 disabled:opacity-40">
                              <CornerDownLeft className="h-3.5 w-3.5" />
                            </button>
                          ) : rasc ? (
                            <button title={todasLojas ? 'Desmarcar (em todas as lojas)' : 'Desmarcar'} disabled={!podeEditar}
                              onClick={() => gravar([{ item, preco: 0 }])}
                              className="h-5 w-5 inline-flex items-center justify-center rounded text-muted-foreground hover:bg-muted disabled:opacity-40">
                              <X className="h-3.5 w-3.5" />
                            </button>
                          ) : <span className="w-5" />}
                        </div>
                      </td>
                      <td className={`${td} text-right bg-indigo-50/30`}>
                        {margemNova != null ? <MargemCell value={margemNova} base={item.margem_hoje} /> : <span className="text-muted-foreground">—</span>}
                      </td>
                      <td className={`${td} bg-indigo-50/30`}>
                        <AjusteStatus
                          item={item}
                          rascunho={rasc}
                          filialAtual={Number(filialAtual)}
                          onHistorico={() => setHistorico(item)}
                          onRegravar={rasc && podeEditar ? () => gravar([{ item, preco: rasc.preco_novo }]) : undefined}
                        />
                      </td>
                    </>
                  )}
                  <td className={`${td} text-right font-mono border-l ${item.impacto_mensal < -0.005 ? 'text-red-600' : item.impacto_mensal > 0.005 ? 'text-green-700' : ''}`}>
                    {fmt2(item.impacto_mensal)}
                  </td>
                </tr>
                {aberto && (
                  <tr>
                    <td colSpan={colSpan} className="border-b p-0">
                      <SimuladorDetalheLinha
                        item={item}
                        filialAtual={Number(filialAtual)}
                        filialSel={aberto.filial}
                        lojas={lojas}
                        rascunho={rasc}
                        simPath={simPathFilial}
                        onTrocarLoja={(f) => setExpandido({ id: item.id_dadospro, filial: f })}
                        onFechar={() => setExpandido(null)}
                      />
                    </td>
                  </tr>
                )}
                </Fragment>
                );
              })}
              {(hasMore || loadingMore) && items.length > 0 && (
                <tr ref={sentinelRef}>
                  <td colSpan={colSpan} className="text-center text-muted-foreground py-4">
                    {loadingMore && <span className="inline-flex items-center gap-2"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Carregando mais...</span>}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {enviarAberto && (
        <EnviarPrecosModal
          filial={filialAtual}
          marcados={marcados}
          alterados={t?.ajuste_alterados ?? 0}
          destino={t?.ajustador_destino ?? 'fila'}
          todasLojas={todasLojas}
          nomeProduto={(id) => items.find(i => i.id_dadospro === id)?.produto}
          onClose={(enviou) => { setEnviarAberto(false); if (enviou) setRefresh(r => r + 1); }}
        />
      )}

      {historico && (
        <HistoricoAjusteModal item={historico} onClose={() => setHistorico(null)} />
      )}
    </div>
  );
}

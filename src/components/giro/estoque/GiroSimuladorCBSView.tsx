'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  GiroSimuladorCBSItem, GiroSimuladorCBSTotais, GiroBeneficioCBS, CURVA_GIRO, GiroCenarioICMS, GiroSimST,
  GiroSimAjuste, GiroSimPrecosResponse, GiroSecaoGrupos, GiroSimPrecoFilial, GiroSimuladorCBSResponse,
} from '@/types/giro';
import { AjusteLoteModal, CandidatoLote, PuladosLote } from './AjusteLoteModal';
import { AgendaEnvioChip, useAgendaEnvio } from './AgendaEnvio';
import { temRecursoApi } from '@/lib/apiSimulador';
import { Card } from '@/components/ui/card';
import { AvisoApiSimulador } from './AvisoApiSimulador';
import { AvisoGiroPendente, useGiroPendente } from './AvisoGiroPendente';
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
  Loader2, Download, AlertTriangle, Play, CornerDownLeft, Send, CheckCheck, Link2, Calculator, Settings2,
} from 'lucide-react';
import {
  AjusteStatus, EnviarPrecosModal, HistoricoAjusteModal, margemNoPreco, parsePreco,
} from './SimuladorAjustador';
import { SimuladorDetalheLinha } from './SimuladorDetalhe';
import { FiltroFornecedor, FornecedorFiltro } from './FiltroFornecedor';

// Chaves de ordenação aceitas pelo backend ('' = padrão: benefício alterado
// primeiro, depois maior perda mensal).
type SortKey = '' | 'produto' | 'curva' | 'venda_30d' | 'preco' | 'margem_hoje' |
  'margem_2027' | 'variacao_perc' | 'impacto_mensal' | 'aliquota_cbs';
type SortDir = 'asc' | 'desc';
type FiltroBeneficio = '' | 'alterado' | GiroBeneficioCBS;
type FiltroAjuste = '' | 'sem' | 'marcados' | 'enviados' | 'alterados';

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
  // Produto sem NF de entrada: crédito de ICMS presumido = custo × % pelo CST de saída
  credIcmsPres: boolean;
  credPres000:  string;   // CST 00 (tributado integral)
  credPres020:  string;   // CST 20 (base reduzida, ex. cesta básica)
}

interface Props {
  filialAtual: string;
  credPresumidoPadrao?: boolean;   // tag Simulador pelo cadastro (portal admin): ICMS presumido já marcado
}

// Uma linha de ajuste: o produto na loja da tela (principal) ou numa das outras lojas
interface Linha {
  filial:               number;
  id_dadospro:          number;
  cod_filial:           number;
  preco:                number;
  preco_sugerido:       number | null;
  margem_hoje:          number;
  margem_2027:          number;
  coef_fixo?:           number;
  coef_preco?:          number;
  rascunho:             GiroSimAjuste | null;
  envio:                GiroSimAjuste | null;
  alterado_retaguarda?: boolean;
  motivo_alterado?:     string;
  cclasstrib:           string;
  principal:            boolean;
  loja?:                GiroSimPrecoFilial;
}
const chaveLinha = (l: { id_dadospro: number; cod_filial: number }) => `${l.id_dadospro}|${l.cod_filial}`;

const PAGE_SIZE = 1000; // cada página recalcula a filial no backend: páginas grandes = menos recálculos
const PARAM_PADRAO: Parametros = {
  aliquota: '10,4', ibsUf: '0,05', ibsMun: '0,05', cenario: 'base_icms',
  credSimples: '1,0', margemAlvo: '', aliqDas: '', partilha: '15,5',
  credIcmsPres: false, credPres000: '12', credPres020: '7',
};
// Parâmetros do crédito de ICMS presumido na query do MVC (contrato 6); desligado = não manda nada
const credPresQs = (p: Parametros) => p.credIcmsPres
  ? { cred_icms_presumido: '1', cred_presumido_000: toNum(p.credPres000) || undefined, cred_presumido_020: toNum(p.credPres020) || undefined }
  : {};
const CENARIO_LABEL: Record<GiroCenarioICMS, string> = {
  base_icms: 'CBS/IBS na base do ICMS',
  fora_icms: 'CBS/IBS fora da base do ICMS',
};

const fmt2 = (v: number) => v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// Saldo ST (não optante do ROT ST), igual ao quadro ST da Formação de Preço do Retaguarda
// (UCIRCULAR.MTFormacaoCalcFields): Efetivo = preço × base/100 × alíq/100 em 2 casas;
// Saldo = Crédito − Efetivo. Sem compra com ST: crédito e efetivo vazios, saldo 0,00.
const arred2 = (v: number) => Math.round((v + Math.sign(v) * 1e-9) * 100) / 100;
function saldoST(st: GiroSimST, preco: number) {
  if (st.credito == null) return { efetivo: null as number | null, saldo: 0 };
  const efetivo = arred2(preco * st.efet_base / 100 * st.efet_aliquota / 100);
  return { efetivo, saldo: arred2(st.credito - efetivo) };
}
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

function MargemCell({ value, base, forte }: { value: number; base?: number; forte?: boolean }) {
  const caiu = base !== undefined && value < base - 0.005;
  const subiu = base !== undefined && value > base + 0.005;
  const color = value < 0 ? 'text-red-600 font-semibold' : caiu ? 'text-red-600' : subiu ? 'text-green-700' : '';
  return <span className={`font-mono ${forte ? 'font-semibold' : ''} ${color}`}>{fmtPct(value)}</span>;
}

// Seta "antes → depois" entre as colunas de um grupo (Tributo, Margem, Preço)
function Seta() {
  return <span className="mr-1 text-muted-foreground/40" aria-hidden>→</span>;
}

// Tributo antes → depois: pagar mais em 2027 piora (vermelho), pagar menos melhora (verde)
function corTributo(antes?: number | null, depois?: number | null): string {
  if (antes == null || depois == null) return '';
  return depois > antes + 0.005 ? 'text-red-600' : depois < antes - 0.005 ? 'text-green-700' : '';
}

// Cabeçalho de grupo (1ª linha do cabeçalho): Tributo, Margem, Preço
function ThGrupo({ children, colSpan, title, className = '' }: {
  children: React.ReactNode; colSpan: number; title?: string; className?: string;
}) {
  return (
    <th colSpan={colSpan} title={title}
      className={`whitespace-nowrap border-b border-l bg-white px-1.5 pt-1 pb-0.5 text-center text-[10px] font-semibold uppercase tracking-wide text-muted-foreground ${className}`}>
      {children}
    </th>
  );
}

function SortIcon({ col, sortKey, sortDir }: { col: SortKey; sortKey: SortKey; sortDir: SortDir }) {
  if (col !== sortKey) return <ChevronsUpDown className="inline h-3 w-3 ml-1 text-muted-foreground/50" />;
  return sortDir === 'asc' ? <ChevronUp className="inline h-3 w-3 ml-1" /> : <ChevronDown className="inline h-3 w-3 ml-1" />;
}

function Th({ children, col, sortKey, sortDir, onSort, className = '', title, rowSpan }: {
  children: React.ReactNode; col?: SortKey; sortKey: SortKey; sortDir: SortDir;
  onSort: (k: SortKey) => void; className?: string; title?: string; rowSpan?: number;
}) {
  if (!col) return <th rowSpan={rowSpan} title={title} className={`whitespace-nowrap font-medium py-1.5 px-1.5 border-b bg-white ${className}`}>{children}</th>;
  return (
    <th
      rowSpan={rowSpan}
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

export default function GiroSimuladorCBSView({ filialAtual, credPresumidoPadrao = false }: Props) {
  const paramInicial: Parametros = { ...PARAM_PADRAO, credIcmsPres: credPresumidoPadrao };
  // Parâmetros: edição local, só valem ao clicar em "Recalcular"
  const [paramEdit, setParamEdit] = useState<Parametros>(paramInicial);
  const [param, setParam]         = useState<Parametros>(paramInicial);
  // padrão das alíquotas: começa em 10,4/0,05/0,05 e troca pelo do banco
  // (SP_RTC_BASE_ALIQUOTAS) na primeira resposta do MVC
  const [padrao, setPadrao]       = useState<Parametros>(paramInicial);

  const buscaInputRef = useRef<HTMLInputElement>(null);
  const [busca, setBusca]   = useState('');
  const [secao, setSecao]   = useState('');
  const [grupoId, setGrupoId] = useState('');
  const [fornecedor, setFornecedor] = useState<FornecedorFiltro | null>(null); // contrato 7
  const [curva, setCurva]   = useState('');
  const [beneficio, setBeneficio]       = useState<FiltroBeneficio>('');
  const [filtroAjuste, setFiltroAjuste] = useState<FiltroAjuste>('');
  const [soSemClass, setSoSemClass]     = useState(false);
  const [soPerdeMargem, setSoPerdeMargem] = useState(false);
  const [showFilters, setShowFilters]   = useState(false);
  // Card de parâmetros (alíquotas, ICMS, margem-alvo) e avisos: fechado por padrão
  const [showParams, setShowParams]     = useState(false);
  const [sortKey, setSortKey] = useState<SortKey>('');
  const [sortDir, setSortDir] = useState<SortDir>('asc');
  // Linha de detalhe aberta embaixo do produto: loja escolhida (clique no preço)
  const [expandido, setExpandido] = useState<{ id: number; filial: number } | null>(null);
  const [exportando, setExportando] = useState(false);
  const [secoes, setSecoes] = useState<GiroSecaoGrupos[] | null>(null);

  // Ajustador: texto digitado, rascunhos gravados nesta sessão (sobrepõem a lista)
  // chave = "id_dadospro|cod_filial" (a linha de cada loja)
  const [edits, setEdits]         = useState<Record<string, string>>({});
  const [rascLocal, setRascLocal] = useState<Record<string, GiroSimAjuste | null>>({});
  const [salvando, setSalvando]   = useState<Record<string, boolean>>({});
  const [msgAjuste, setMsgAjuste] = useState<{ tipo: 'erro' | 'ok'; texto: string } | null>(null);
  const [lote, setLote]           = useState(false);
  const [enviarAberto, setEnviarAberto] = useState(false);
  const [loteAberto, setLoteAberto] = useState(false);          // ajuste em lote: perderam benefício
  // abre o envio quando a lista recarregar: 1 = esperando começar a carregar, 2 = esperando terminar
  const [enviarAposCarga, setEnviarAposCarga] = useState<0 | 1 | 2>(0);
  const [historico, setHistorico] = useState<GiroSimuladorCBSItem | null>(null);
  const [refresh, setRefresh]     = useState(0);
  // Tag "preço igual em todas as lojas": null = da configuração; marcada à mão sobrepõe
  const [precoIgualManual, setPrecoIgualManual] = useState<boolean | null>(null);
  // Linhas das outras lojas: fechadas; abrem por produto (ou todas pelo botão)
  const [lojasAbertas, setLojasAbertas]       = useState<Record<number, boolean>>({});
  const [abrirTodasLojas, setAbrirTodasLojas] = useState(false);

  const consolidado = filialAtual === '0';
  const hasFilters = !!curva;
  const paramAlterado = JSON.stringify(paramEdit) !== JSON.stringify(param);
  // lembra se o usuário deixou o card de parâmetros aberto
  useEffect(() => {
    try { if (localStorage.getItem('giro.simcbs.params') === '1') setShowParams(true); } catch { /* sem storage */ }
  }, []);
  const alternarParams = () => setShowParams(v => {
    try { localStorage.setItem('giro.simcbs.params', v ? '0' : '1'); } catch { /* sem storage */ }
    return !v;
  });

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
    ...credPresQs(param),
    margem_alvo:      toNum(param.margemAlvo) || undefined,
    aliq_das:         toNum(param.aliqDas) || undefined,
    partilha_cbs:     toNum(param.partilha) || undefined,
    secao:            secao || undefined,
    grupo_id:         grupoId || undefined,
    fornecedor:       fornecedor?.id,
    curva:            curva || undefined,
    busca:            busca || undefined,
    beneficio:        beneficio || undefined,
    ajuste:           filtroAjuste || undefined,
    outras_filiais:   '1',   // sempre: cada produto traz as outras lojas ativas
    sem_cclasstrib:   soSemClass ? '1' : undefined,
    perde_margem:     soPerdeMargem ? '1' : undefined,
    order_by:         sortKey || undefined,
    order_dir:        sortKey ? sortDir : undefined,
  })}`, [filialAtual, param, secao, grupoId, fornecedor, curva, busca, beneficio, filtroAjuste, soSemClass, soPerdeMargem, sortKey, sortDir]);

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
    ...credPresQs(param),
    margem_alvo:      toNum(param.margemAlvo) || undefined,
    aliq_das:         toNum(param.aliqDas) || undefined,
    partilha_cbs:     toNum(param.partilha) || undefined,
    busca:            buscaProduto,
  })}`, [param]);

  const resetKey = [filialAtual, JSON.stringify(param), secao, grupoId, fornecedor?.id ?? '', curva, busca, beneficio, filtroAjuste,
    soSemClass, soPerdeMargem, sortKey, sortDir, refresh].join('|');

  const { items, totais, loading, loadingMore, error, hasMore, scrollRef, sentinelRef, loadMore } =
    useGiroInfiniteList<GiroSimuladorCBSItem, GiroSimuladorCBSTotais>({
      buildPath, pageSize: PAGE_SIZE, resetKey, enabled: !consolidado,
    });

  // Primeiro uso: loja sem nenhum produto processado pelo MonitorGiro
  const giroPendente = useGiroPendente(filialAtual, refresh);

  // Lista recarregada: o que estava gravado localmente já veio do banco
  useEffect(() => { setRascLocal({}); setEdits({}); setExpandido(null); setLojasAbertas({}); }, [resetKey]);

  // Alíquotas base do banco: viram o padrão e, se o usuário ainda não mexeu
  // nas alíquotas, entram nos parâmetros (recalcula só se forem diferentes)
  const aliqBase = totais?.aliquotas_base;
  useEffect(() => {
    if (!aliqBase) return;
    const pct = (v: number) => v.toLocaleString("pt-BR", { maximumFractionDigits: 4 });
    const novo = { aliquota: pct(aliqBase.aliquota_cbs), ibsUf: pct(aliqBase.aliquota_ibs_uf), ibsMun: pct(aliqBase.aliquota_ibs_mun) };
    if (novo.aliquota === padrao.aliquota && novo.ibsUf === padrao.ibsUf && novo.ibsMun === padrao.ibsMun) return;
    const ehPadrao = (p: Parametros) => p.aliquota === padrao.aliquota && p.ibsUf === padrao.ibsUf && p.ibsMun === padrao.ibsMun;
    setPadrao(p => ({ ...p, ...novo }));
    setParamEdit(p => (ehPadrao(p) ? { ...p, ...novo } : p));
    setParam(p => (ehPadrao(p) ? { ...p, ...novo } : p));
  }, [aliqBase?.aliquota_cbs, aliqBase?.aliquota_ibs_uf, aliqBase?.aliquota_ibs_mun]); // eslint-disable-line react-hooks/exhaustive-deps

  const regimeSimples = !!totais?.regime_simples;
  const tabelaOk = !!totais?.ajustador_tabela_ok;
  // Liberado junto com o simulador; só aparece com o MVC que tem o ajustador
  const ajustador = totais?.ajustador_tabela_ok !== undefined;
  const podeEditar = ajustador && tabelaOk && !loading;
  // envio agendado: MVC da loja com contrato 5 (a API guarda e envia na hora marcada)
  const podeAgendar = !!ajustador && !!tabelaOk && temRecursoApi(totais?.api, 5);
  const agenda = useAgendaEnvio(filialAtual, podeAgendar, refresh);
  // Tag "preço igual em todas as lojas": começa pela configuração (CONFIG.PRECOS_FILIAIS
  // = 0 = mesmo preço em todas) e pode ser trocada à mão em qualquer caso
  const precoUnicoConfig = (totais?.ajustador_precos_filiais ?? 0) === 0;
  const todasLojas = precoIgualManual ?? precoUnicoConfig;

  // Linhas de ajuste de um produto: a loja da tela + as outras lojas ativas
  const linhasDoProduto = useCallback((it: GiroSimuladorCBSItem): Linha[] => {
    const principal: Linha = {
      filial: Number(filialAtual), id_dadospro: it.id_dadospro, cod_filial: it.cod_filial,
      preco: it.preco, preco_sugerido: it.preco_sugerido, margem_hoje: it.margem_hoje,
      margem_2027: it.margem_2027, coef_fixo: it.coef_fixo, coef_preco: it.coef_preco,
      rascunho: it.rascunho ?? null, envio: it.envio ?? null,
      alterado_retaguarda: it.alterado_retaguarda, motivo_alterado: it.motivo_alterado,
      cclasstrib: it.cclasstrib, principal: true,
    };
    const outras: Linha[] = (it.precos_filiais ?? [])
      .filter(f => String(f.filial) !== filialAtual)
      .map(f => ({
        filial: f.filial, id_dadospro: f.id_dadospro, cod_filial: f.cod_filial,
        preco: f.preco, preco_sugerido: f.preco_sugerido ?? null, margem_hoje: f.margem_hoje ?? 0,
        margem_2027: f.margem_2027 ?? 0, coef_fixo: f.coef_fixo, coef_preco: f.coef_preco,
        rascunho: f.rascunho ?? null, envio: f.envio ?? null,
        alterado_retaguarda: f.alterado_retaguarda, motivo_alterado: f.motivo_alterado,
        cclasstrib: it.cclasstrib, principal: false, loja: f,
      }));
    return [principal, ...outras];
  }, [filialAtual]);

  const rascunhoDe = useCallback((l: Linha): GiroSimAjuste | null => {
    const k = chaveLinha(l);
    return k in rascLocal ? rascLocal[k] : (l.rascunho ?? null);
  }, [rascLocal]);

  // Marcados = total do backend + o que mudou nesta sessão. Preço igual: só a loja da
  // tela (o envio leva para todas); preço por loja: as marcações de todas as lojas.
  // Recuperado com marcados (contrato 8) também soma o que mudou nesta sessão na loja
  // da tela: (preço marcado novo - anterior) x (1 - coef_preco) x venda 30d, a partir
  // do preço enviado pendente ou do atual (mesma conta do MVC).
  const [marcados, marcadosTela, recMarcadoLocal] = useMemo(() => {
    let n = todasLojas ? (totais?.ajuste_marcados ?? 0) : (totais?.ajuste_marcados_lojas ?? totais?.ajuste_marcados ?? 0);
    let nTela = totais?.ajuste_marcados ?? 0;
    let rec = 0;
    for (const it of items) {
      for (const l of linhasDoProduto(it)) {
        const k = chaveLinha(l);
        if (!(k in rascLocal)) continue;
        const d = (rascLocal[k] ? 1 : 0) - (l.rascunho ? 1 : 0);
        if (l.principal) nTela += d;
        if (l.principal || !todasLojas) n += d;
        if (l.principal && l.coef_preco != null) {
          const base = l.envio && !l.envio.aplicado && l.envio.preco_novo > 0 ? l.envio.preco_novo : l.preco;
          const antes = l.rascunho?.preco_novo || base;
          const agora = rascLocal[k]?.preco_novo || base;
          rec += (agora - antes) * (1 - l.coef_preco) * (it.venda_30d ?? 0);
        }
      }
    }
    return [Math.max(0, n), Math.max(0, nTela), rec];
  }, [totais, items, rascLocal, todasLojas, linhasDoProduto]);

  const grupos = useMemo(() => secoes?.find(s => String(s.codigo) === secao)?.grupos ?? [], [secoes, secao]);

  const toggleSort = (key: SortKey) => {
    if (key === sortKey) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else {
      setSortKey(key);
      setSortDir(key === 'produto' || key === 'curva' || key === 'impacto_mensal' || key === 'margem_2027' ? 'asc' : 'desc');
    }
  };

  // Grava (preço > 0) ou descarta (preço 0) rascunhos no GIRO_SIM_PRECO, uma chamada
  // por loja. Preço igual em todas: o MVC replica (ou remove) nas outras lojas do
  // produto; aqui a tela espelha o mesmo resultado nas linhas carregadas.
  const gravar = useCallback(async (lista: { linha: Linha; preco: number; irmas: Linha[] }[]): Promise<boolean> => {
    if (lista.length === 0) return true;
    let ok = true;
    const chaves = lista.map(l => chaveLinha(l.linha));
    setSalvando(s => ({ ...s, ...Object.fromEntries(chaves.map(k => [k, true])) }));
    setMsgAjuste(null);
    const porLoja = new Map<number, typeof lista>();
    for (const l of lista) porLoja.set(l.linha.filial, [...(porLoja.get(l.linha.filial) ?? []), l]);
    try {
      for (const [loja, itensLoja] of Array.from(porLoja.entries())) {
        for (let i = 0; i < itensLoja.length; i += 500) {
          const parte = itensLoja.slice(i, i + 500);
          const resp = await apiFetchClient<GiroSimPrecosResponse>('/api/giro/simulador-cbs/precos', {
            method: 'POST',
            body: JSON.stringify({
              filial:           loja,
              cenario:          param.cenario,
              aliquota_cbs:     num(param.aliquota, 10.4),
              aliquota_ibs_uf:  num(param.ibsUf, 0.05),
              aliquota_ibs_mun: num(param.ibsMun, 0.05),
              margem_alvo:      toNum(param.margemAlvo) ? num(param.margemAlvo, 0) : null,
              todas_filiais:    todasLojas,   // marca (ou desmarca) o mesmo preço nas outras lojas
              itens: parte.map(({ linha, preco }) => ({
                id_dadospro:    linha.id_dadospro,
                cod_filial:     linha.cod_filial,
                preco_novo:     preco,
                preco_sugerido: linha.preco_sugerido,
                margem_hoje:    linha.margem_hoje,
                margem_2027:    linha.margem_2027,
                margem_nova:    preco > 0 ? margemNoPreco(linha, preco) : null,
                cclasstrib:     linha.cclasstrib,
              })),
            }),
          });
          if (!resp.ok) throw new Error(resp.erro || 'Falha ao gravar');
          const idSim = new Map((resp.itens ?? []).map(x => [`${x.id_dadospro}|${x.cod_filial}`, x.id]));
          const falhas = new Set((resp.erros ?? []).map(e => e.id_dadospro));
          const replicou = todasLojas && resp.todas_filiais === true;
          const agora = new Date().toISOString();
          const rascunhoNovo = (l: Linha, preco: number, id: number): GiroSimAjuste => ({
            id, situacao: 'R', preco_novo: preco,
            preco_sugerido: l.preco_sugerido ?? 0, margem_nova: margemNoPreco(l, preco) ?? 0,
            preco_simulado: l.preco, data_hora: agora, usuario: 0, data_envio: null,
            usuario_envio: 0, circular_digito: 0, filial_origem: loja,
          });
          setRascLocal(r => {
            const novo = { ...r };
            for (const { linha, preco, irmas } of parte) {
              if (falhas.has(linha.id_dadospro)) continue;
              const k = chaveLinha(linha);
              novo[k] = preco > 0 ? rascunhoNovo(linha, preco, idSim.get(k) ?? 0) : null;
              if (!replicou) continue;
              // mesmo resultado do MVC: loja que já está no preço novo fica sem marcação
              for (const irma of irmas) {
                if (chaveLinha(irma) === k) continue;
                novo[chaveLinha(irma)] = preco > 0 && Math.abs(irma.preco - preco) >= 0.005
                  ? rascunhoNovo(irma, preco, 0) : null;
              }
            }
            return novo;
          });
          setEdits(e => {
            const novo = { ...e };
            for (const { linha } of parte) if (!falhas.has(linha.id_dadospro)) delete novo[chaveLinha(linha)];
            return novo;
          });
          if (resp.erros?.length) {
            ok = false;
            setMsgAjuste({ tipo: 'erro', texto: resp.erros.map(e => `${e.id_dadospro}: ${e.erro}`).join(' · ') });
          } else if (todasLojas && resp.todas_filiais === undefined) {
            setMsgAjuste({ tipo: 'erro', texto: 'O servidor da empresa ainda não marca o preço nas outras lojas (atualizar o MVC). A marcação ficou só nesta loja.' });
          }
        }
      }
    } catch (e) {
      ok = false;
      setMsgAjuste({ tipo: 'erro', texto: e instanceof Error ? e.message : String(e) });
    } finally {
      setSalvando(s => { const n = { ...s }; for (const k of chaves) delete n[k]; return n; });
    }
    return ok;
  }, [param, todasLojas]);

  const confirmarEdicao = (linha: Linha, irmas: Linha[]) => {
    const k = chaveLinha(linha);
    const texto = edits[k];
    if (texto === undefined) return;
    const rasc = rascunhoDe(linha);
    const preco = texto.trim() === '' ? 0 : parsePreco(texto);
    if (preco == null || preco < 0) {
      setMsgAjuste({ tipo: 'erro', texto: `Preço inválido: ${texto}` });
      return;
    }
    if ((preco === 0 && !rasc) || (rasc && Math.abs(rasc.preco_novo - preco) < 0.005)) {
      setEdits(e => { const n = { ...e }; delete n[k]; return n; });
      return;
    }
    gravar([{ linha, preco, irmas }]);
  };

  // Preço igual: o sugerido da loja da tela vale para todas. Preço por loja: cada loja
  // (linhas das outras lojas inclusive) recebe o próprio sugerido.
  const marcarSugeridos = async () => {
    const alvo: { linha: Linha; preco: number; irmas: Linha[] }[] = [];
    for (const it of items) {
      const linhas = linhasDoProduto(it);
      for (const l of linhas) {
        if (todasLojas && !l.principal) continue;
        if (l.preco_sugerido == null || rascunhoDe(l) || Math.abs(l.preco_sugerido - l.preco) < 0.005) continue;
        alvo.push({ linha: l, preco: l.preco_sugerido, irmas: linhas });
      }
    }
    if (alvo.length === 0) { setMsgAjuste({ tipo: 'ok', texto: 'Nenhum produto carregado com preço sugerido diferente do atual e sem marcação.' }); return; }
    if (!window.confirm(`Marcar o preço sugerido como preço novo em ${alvo.length} ${todasLojas ? 'produto(s) (em todas as lojas)' : 'linha(s) de loja'}?\nNada é enviado ao Retaguarda até clicar em "Enviar".`)) return;
    setLote(true);
    await gravar(alvo);
    setLote(false);
  };

  // Ajuste em lote: TODOS os produtos da filial que perderam benefício (todas as páginas,
  // sem os outros filtros da tela), com os parâmetros da tela. Mesmas regras de
  // "Marcar sugeridos", sem sobrescrever marcação existente nem produto pendente na lista.
  const carregarLote = useCallback(async () => {
    const dados: GiroSimuladorCBSItem[] = [];
    for (let off = 0; ; off += PAGE_SIZE) {
      const r = await apiFetchClient<GiroSimuladorCBSResponse>(`/api/giro/simulador-cbs${qs({
        filial: filialAtual, limit: PAGE_SIZE, offset: off,
        aliquota_cbs:     toNum(param.aliquota) || undefined,
        aliquota_ibs_uf:  toNum(param.ibsUf) || undefined,
        aliquota_ibs_mun: toNum(param.ibsMun) || undefined,
        cenario:          param.cenario,
        credito_simples:  toNum(param.credSimples) || undefined,
        ...credPresQs(param),
        margem_alvo:      toNum(param.margemAlvo) || undefined,
        aliq_das:         toNum(param.aliqDas) || undefined,
        partilha_cbs:     toNum(param.partilha) || undefined,
        beneficio:        'perdeu',
        outras_filiais:   '1',
      })}`);
      const pag = r.dados ?? [];
      dados.push(...pag);
      if (pag.length === 0 || dados.length >= (r.Total ?? 0)) break;
    }
    const candidatos: CandidatoLote<{ linha: Linha; irmas: Linha[] }>[] = [];
    const pulados: PuladosLote = { semSugestao: 0, jaMarcado: 0, pendente: 0, alterado: 0 };
    for (const it of dados) {
      const linhas = linhasDoProduto(it);
      for (const l of linhas) {
        if (todasLojas && !l.principal) continue;
        if (l.alterado_retaguarda) { pulados.alterado++; continue; }
        if (rascunhoDe(l)) { pulados.jaMarcado++; continue; }
        if (l.envio && l.envio.situacao === 'F' && !l.envio.aplicado) { pulados.pendente++; continue; }
        if (!(l.preco > 0) || l.preco_sugerido == null || Math.abs(l.preco_sugerido - l.preco) < 0.005) { pulados.semSugestao++; continue; }
        candidatos.push({
          ref: { linha: l, irmas: linhas }, produto: it.produto, filial: l.filial,
          preco: l.preco, sugerido: l.preco_sugerido, varPerc: (l.preco_sugerido / l.preco - 1) * 100,
          venda30: l.principal ? it.venda_30d : l.loja?.venda_30d ?? 0,
          impacto: l.principal ? it.impacto_mensal : l.loja?.impacto_mensal ?? 0,
        });
      }
    }
    return { candidatos, pulados, produtos: dados.length };
  }, [filialAtual, param, todasLojas, linhasDoProduto, rascunhoDe]);

  const marcarLote = useCallback(async (lista: CandidatoLote<{ linha: Linha; irmas: Linha[] }>[]) => {
    setLote(true);
    const ok = await gravar(lista.map(c => ({ linha: c.ref.linha, preco: c.sugerido, irmas: c.ref.irmas })));
    setLote(false);
    return ok;
  }, [gravar]);

  // Depois do lote a lista recarrega (os totais de marcados vêm do banco) e, se o
  // usuário pediu, o envio abre com a contagem já atualizada
  useEffect(() => {
    if (enviarAposCarga === 1 && loading) setEnviarAposCarga(2);
    else if (enviarAposCarga === 2 && !loading && totais) { setEnviarAposCarga(0); setEnviarAberto(true); }
  }, [enviarAposCarga, loading, totais]);

  const desmarcarCarregados = async () => {
    const alvo: { linha: Linha; preco: number; irmas: Linha[] }[] = [];
    for (const it of items) {
      const linhas = linhasDoProduto(it);
      for (const l of linhas) if (rascunhoDe(l)) alvo.push({ linha: l, preco: 0, irmas: linhas });
    }
    if (alvo.length === 0) return;
    if (!window.confirm(`Descartar ${alvo.length} marcação(ões) de preço carregada(s)?`)) return;
    setLote(true);
    await gravar(alvo);
    setLote(false);
  };

  // Exportação: carrega todas as páginas e gera o Excel com os parâmetros usados
  useEffect(() => {
    if (!exportando || loading || loadingMore) return;
    if (hasMore) { loadMore(); return; }
    const headers = [
      'Código', 'Produto', 'Seção', 'Grupo', 'Fornecedor padrão', 'Curva', 'Venda 30d', 'Preço atual', 'Custo',
      'cClassTrib', 'Tratamento CBS/IBS', 'Sem cClassTrib (alíq. cheia)', 'Redução (%)', 'Alíq. CBS efetiva (%)', 'Alíq. IBS efetiva (%)',
      'Custo CLD hoje', 'Margem hoje (%)', 'PIS+COFINS a pagar',
      'Base CBS/IBS', 'CBS débito', 'IBS débito', 'ICMS+FCP 2027', 'Crédito CBS', 'Crédito IBS', 'CBS+IBS a pagar',
      'Custo CLD 2027', 'Margem 2027 (%)', 'Preço sugerido', 'Variação (R$)', 'Variação (%)',
      'Impacto mensal (R$)', 'Benefício', 'Fornecedor Simples', 'ICMS presumido (sem NF)',
      ...(ajustador ? ['Preço novo', 'Margem nova (%)', 'Situação ajuste'] : []),
    ];
    const rows = items.map(d => {
      const rasc = rascunhoDe(linhasDoProduto(d)[0]);
      const situacao = d.alterado_retaguarda ? 'Alterado no Retaguarda' : rasc ? 'Marcado'
        : d.envio ? (d.envio.situacao === 'F' ? 'Enviado p/ fila' : 'Trocado') : '';
      return [
        d.cod_pro, d.produto, d.secao, d.grupo, d.fornecedor ?? '', d.curva, d.venda_30d, d.preco, d.custo,
        d.cclasstrib, d.tratamento_cbs, d.sem_cclasstrib ? 'Sim' : 'Não', d.reducao_cbs, d.aliquota_cbs_efetiva, d.aliquota_ibs_efetiva ?? '',
        d.custo_cld_hoje, d.margem_hoje, d.pis_cofins_pagar,
        d.base_iva ?? '', d.cbs_valor ?? d.cbs_debito, d.ibs_valor ?? '', d.icms_2027 ?? '', d.credito_cbs ?? d.cbs_credito, d.credito_ibs ?? '', d.cbs_pagar,
        d.custo_cld_2027, d.margem_2027, d.preco_sugerido, d.variacao_valor, d.variacao_perc,
        d.impacto_mensal, d.beneficio, d.fornecedor_simples ? 'Sim' : 'Não', d.icms_presumido ? 'Sim' : 'Não',
        ...(ajustador ? [rasc?.preco_novo ?? '', rasc ? (margemNoPreco(d, rasc.preco_novo) ?? '') : '', situacao] : []),
      ];
    });
    rows.push(
      [],
      [`Parâmetros: CBS ${param.aliquota}% · IBS UF ${param.ibsUf}% + Mun ${param.ibsMun}% · ${CENARIO_LABEL[param.cenario]} · crédito Simples ${param.credSimples}%${param.credIcmsPres ? ` · ICMS presumido sem NF ${param.credPres000}% (CST 00) / ${param.credPres020}% (CST 20)` : ''} · ${param.margemAlvo ? `margem-alvo ${param.margemAlvo}%` : 'mantém margem atual'} · filial ${filialAtual}${fornecedor ? ` · fornecedor ${fornecedor.nome}` : ''}`],
    );
    downloadXlsx(`simulador_cbs_ibs_2027_filial_${filialAtual}.xlsx`, headers, rows, 'Simulador CBS IBS');
    setExportando(false);
  }, [exportando, hasMore, loading, loadingMore, items, filialAtual, param, loadMore, ajustador, rascunhoDe, linhasDoProduto]);

  if (consolidado) {
    return (
      <div className="h-full flex items-center justify-center p-8 text-sm text-muted-foreground text-center">
        O simulador usa o preço e o custo de cada filial.<br />Selecione uma filial (não o consolidado) para simular.
      </div>
    );
  }

  if (error) return <div className="h-full flex items-center justify-center text-destructive text-sm p-8">{error}</div>;

  const t = totais;
  // Contrato 8: o impacto vai sendo recuperado pelos preços aplicados, enviados e marcados
  const temSaldo = !!t && t.impacto_inicial != null;
  const recAplic = t?.recuperado_aplicado ?? 0, recEnv = t?.recuperado_enviado ?? 0, recMarc = (t?.recuperado_marcado ?? 0) + recMarcadoLocal;
  const impInicial = t?.impacto_inicial ?? 0;
  const recTotal = recAplic + recEnv + recMarc;
  const saldo = impInicial + recTotal;
  const pctRec = impInicial < -0.005 ? Math.max(0, Math.min(100, recTotal / -impInicial * 100)) : 0;
  const impactoKpi = temSaldo && impInicial < -0.005
    ? {
        label: 'Impacto mensal · saldo a recuperar',
        value: saldo > 0.005 ? `+R$ ${fmt2(saldo)}` : `R$ ${fmt2(saldo)}`,
        color: saldo < -0.005 ? 'text-red-600' : 'text-green-700',
        title: `Impacto no lucro antes dos ajustes: R$ ${fmt2(impInicial)}/mês\n`
          + `Recuperado com os preços novos: R$ ${fmt2(recTotal)} (${fmtPct(pctRec)})\n`
          + `  · aplicados no cadastro: R$ ${fmt2(recAplic)}\n`
          + `  · enviados, aguardando o Retaguarda: R$ ${fmt2(recEnv)}\n`
          + `  · marcados, ainda não enviados: R$ ${fmt2(recMarc)}\n`
          + `Saldo = impacto antes dos ajustes + recuperado (venda 30d × lucro 2027 no preço novo).`
          + (saldo > 0.005 ? '\nPositivo: os preços novos dão mais lucro que hoje (o sugerido mantém a margem %).' : ''),
        sub: (
          <div className="mt-0.5">
            <div className="h-1.5 w-full rounded bg-red-100 overflow-hidden flex">
              <div className="h-full bg-green-600" style={{ width: `${Math.min(pctRec, recAplic / -impInicial * 100)}%` }} />
              <div className="h-full bg-green-400" style={{ width: `${Math.max(0, Math.min(pctRec, (recAplic + recEnv) / -impInicial * 100) - recAplic / -impInicial * 100)}%` }} />
              <div className="h-full bg-green-200" style={{ width: `${Math.max(0, pctRec - (recAplic + recEnv) / -impInicial * 100)}%` }} />
            </div>
            <p className="truncate text-[10px] leading-tight text-muted-foreground">de R$ {fmt2(impInicial)} · {fmtPct(pctRec)} recuperado</p>
          </div>
        ),
      }
    : { label: 'Impacto mensal no lucro', value: t ? `R$ ${fmt2(temSaldo ? impInicial : t.impacto_mensal)}` : '—',
        color: t && (temSaldo ? impInicial : t.impacto_mensal) < 0 ? 'text-red-600' : 'text-green-700' };

  const kpis: { label: string; value: string; color: string; onClick?: () => void; ativo?: boolean; title?: string; sub?: ReactNode }[] = [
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
      ...(param.credIcmsPres ? [{ label: 'ICMS presumido (sem NF)', value: t?.icms_presumido != null ? String(t.icms_presumido) : '—', color: 'text-amber-700' }] : []),
    ] : []),
    impactoKpi,
    { label: 'Reajuste médio (pond. venda)',
      value: t?.reajuste_medio_ponderado != null ? fmtPct(t.reajuste_medio_ponderado) : '—', color: 'text-foreground' },
  ];

  const stAtivo = !!totais?.st_nao_rot;
  const colSpan = 13 + (ajustador ? 3 : 0) + (stAtivo ? 3 : 0);
  const abrirDetalhe = (id: number, filial: number) =>
    setExpandido(e => e && e.id === id && e.filial === filial ? null : { id, filial });

  return (
    <div className="h-full flex flex-col gap-3 p-4 overflow-hidden">
      <div className="shrink-0 flex items-start gap-3">
        <div className="min-w-0 flex-1">
        <h1 className="text-xl font-bold tracking-tight">Simulador CBS/IBS 2027</h1>
        <p className="text-muted-foreground text-sm">
          {loading ? 'Calculando...' : `${items.length} de ${t?.produtos ?? 0} produtos`}
          {' · '}Filial {filialAtual}
          {' · '}{regimeSimples
            ? 'Simples Nacional (DAS): PIS/COFINS da partilha viram CBS+IBS, sem segregação de monofásicos'
            : `PIS/COFINS substituídos por CBS ${param.aliquota}% + IBS ${param.ibsUf}% UF + ${param.ibsMun}% Mun · ${CENARIO_LABEL[param.cenario]} · crédito de CBS/IBS na compra`}
          {toNum(param.margemAlvo) ? ` · margem-alvo ${param.margemAlvo}%` : ''}
        </p>
        </div>
        <div className="shrink-0 flex items-center gap-2">
          <button onClick={alternarParams}
            title={showParams ? 'Esconder os parâmetros da simulação' : 'Mostrar os parâmetros da simulação (alíquotas, ICMS, crédito do Simples, margem-alvo) e os avisos'}
            className={`relative inline-flex items-center gap-1.5 h-8 px-2.5 text-xs border rounded-md ${showParams ? 'border-primary bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}>
            <Settings2 className="h-3.5 w-3.5" /> Parâmetros
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showParams ? 'rotate-180' : ''}`} />
            {!showParams && (regimeSimples || !!t?.sem_cclasstrib) && (
              <span className="absolute -top-1 -right-1 h-2.5 w-2.5 rounded-full bg-amber-500 ring-2 ring-white" title="Há avisos no card de parâmetros" />
            )}
          </button>
          <button
            onClick={() => setExportando(true)}
            disabled={exportando || loading}
            className="inline-flex items-center gap-1.5 h-8 px-2.5 text-xs border rounded-md text-muted-foreground hover:text-foreground disabled:opacity-50"
          >
            {exportando ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            Exportar Excel
          </button>
        </div>
      </div>

      {/* Parâmetros da simulação e avisos (abre pelo botão Parâmetros) */}
      {showParams && (<>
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
                <SelectTrigger className="w-60 h-9 bg-background"><SelectValue>{(v: string) => CENARIO_LABEL[v === 'fora_icms' ? 'fora_icms' : 'base_icms']}</SelectValue></SelectTrigger>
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
            {temRecursoApi(totais?.api, 6) && (
              <div className="flex flex-col gap-1">
                <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer"
                  title="Para produto sem nota de entrada (loja que não lança as compras): considera um crédito de ICMS de custo × % pelo CST de saída. CST 00 (tributado integral) e CST 20 (base reduzida, ex. cesta básica). Outros CSTs (ST, isento) seguem sem crédito. Vale para a margem de hoje e a de 2027.">
                  <input type="checkbox" checked={paramEdit.credIcmsPres}
                    onChange={e => setParamEdit(p => ({ ...p, credIcmsPres: e.target.checked }))} />
                  Sem NF: crédito ICMS presumido (%)
                </label>
                <div className="flex items-center gap-1">
                  <span className="text-[10px] text-muted-foreground">CST 00</span>
                  <Input value={paramEdit.credPres000} disabled={!paramEdit.credIcmsPres}
                    onChange={e => setParamEdit(p => ({ ...p, credPres000: e.target.value }))} className="w-14 h-9 bg-background" />
                  <span className="text-[10px] text-muted-foreground">CST 20</span>
                  <Input value={paramEdit.credPres020} disabled={!paramEdit.credIcmsPres}
                    onChange={e => setParamEdit(p => ({ ...p, credPres020: e.target.value }))} className="w-14 h-9 bg-background" />
                </div>
              </div>
            )}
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
        {JSON.stringify(paramEdit) !== JSON.stringify(padrao) && (
          <button onClick={() => { setParamEdit(padrao); setParam(padrao); }} className="h-9 px-2 text-xs text-muted-foreground hover:text-foreground">
            Restaurar padrão
          </button>
        )}
      </div>

      <AvisoApiSimulador api={totais?.api} carregado={!!totais} />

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

      </>)}

      {/* Primeiro uso: fora do card de parâmetros, que vem fechado */}
      {giroPendente && (
        <AvisoGiroPendente pendente={giroPendente} filial={filialAtual} peloCadastro={credPresumidoPadrao}
          verificando={loading} onVerificar={() => setRefresh(n => n + 1)} />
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
              <span className="inline-flex rounded-md border border-indigo-200 overflow-hidden bg-white">
                {([['', 'Todos'],
                   ...(temRecursoApi(t?.api, 8) ? [['sem', `Sem ajuste (${t?.ajuste_sem ?? 0})`]] : []),
                   ['marcados', `Marcados (${marcadosTela})`], ['enviados', `Enviados (${t?.ajuste_enviados ?? 0})`],
                   ['alterados', `Alterados no Retaguarda (${t?.ajuste_alterados ?? 0})`]] as [FiltroAjuste, string][]).map(([v, label]) => (
                  <button key={v || 'todos'} onClick={() => setFiltroAjuste(v)}
                    className={`h-7 px-2 border-r last:border-0 ${filtroAjuste === v ? 'bg-indigo-600 text-white' : v === 'alterados' && (t?.ajuste_alterados ?? 0) > 0 ? 'text-red-700' : 'text-muted-foreground hover:text-foreground'}`}>
                    {label}
                  </button>
                ))}
              </span>
              <span className="ml-auto flex items-center gap-2">
                {!regimeSimples && (
                  <button onClick={() => setLoteAberto(true)} disabled={!podeEditar || lote || !(t?.perderam_beneficio)}
                    title="Marca o preço sugerido em TODOS os produtos da loja que perderam benefício (não só os carregados) e pergunta se envia para o Retaguarda"
                    className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-red-300 bg-white text-red-800 hover:bg-red-50 disabled:opacity-50">
                    <CheckCheck className="h-3.5 w-3.5" /> Ajustar perderam benefício ({t?.perderam_beneficio ?? 0})
                  </button>
                )}
                <button onClick={marcarSugeridos} disabled={!podeEditar || lote}
                  title="Usa o preço sugerido como preço novo nos produtos carregados (filtre por seção/grupo antes)"
                  className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-indigo-300 bg-white text-indigo-800 hover:bg-indigo-100 disabled:opacity-50">
                  {lote ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCheck className="h-3.5 w-3.5" />} Marcar sugeridos
                </button>
                <button onClick={desmarcarCarregados} disabled={!podeEditar || lote}
                  className="h-8 px-2 rounded-md text-muted-foreground hover:text-foreground disabled:opacity-50">
                  Desmarcar carregados
                </button>
                {podeAgendar && (
                  <AgendaEnvioChip pendente={agenda.pendente} ultimo={agenda.ultimo} agora={agenda.dados?.agora}
                    podeEditar={podeEditar} onMudou={() => { agenda.reload(); setRefresh(r => r + 1); }}
                    nomeProduto={(id) => items.find(i => i.id_dadospro === id)?.produto} />
                )}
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
        {kpis.map(({ label, value, color, onClick, ativo, title, sub }) => (
          <div
            key={label}
            onClick={onClick}
            title={title}
            className={`rounded-md border bg-card px-2.5 py-1 ${onClick ? 'cursor-pointer hover:bg-muted/40' : ''} ${ativo ? 'ring-2 ring-primary' : ''}`}
          >
            <p className="truncate text-[10px] leading-tight text-muted-foreground" title={title ? undefined : label}>{label}</p>
            <p className={`text-base font-bold leading-tight ${color}`}>{value}</p>
            {sub}
          </div>
        ))}
      </div>

      {/* Busca, seção/grupo, benefício, filtros, exportar */}
      <div className="flex flex-wrap items-center gap-2 shrink-0">
        <form onSubmit={(e) => { e.preventDefault(); setBusca((buscaInputRef.current?.value ?? '').trim()); }} className="flex items-center gap-2">
          <input
            ref={buscaInputRef}
            placeholder="Produto / seção / grupo / código..."
            className="h-8 w-48 rounded-md border border-input bg-transparent px-2.5 py-1 text-sm uppercase outline-none placeholder:text-muted-foreground placeholder:normal-case focus-visible:border-ring"
          />
          <button type="submit" disabled={loading} title="Aplicar a busca" className="inline-flex items-center justify-center h-8 w-8 border rounded-md text-muted-foreground hover:text-foreground disabled:opacity-50">
            <Search className="h-4 w-4" />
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
              <SelectTrigger className="w-44 h-8 text-xs"><SelectValue>{(v: string) => !v || v === 'all' ? 'Todas as seções' : (secoes.find(s => String(s.codigo) === v)?.descricao || `Seção ${v}`)}</SelectValue></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Todas as seções</SelectItem>
                {secoes.map(s => <SelectItem key={s.codigo} value={String(s.codigo)}>{s.descricao || `Seção ${s.codigo}`}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={grupoId || 'all'} onValueChange={(v) => setGrupoId(!v || v === 'all' ? '' : v)} disabled={!secao || grupos.length === 0}>
              <SelectTrigger className="w-40 h-8 text-xs"><SelectValue>{(v: string) => !v || v === 'all' ? 'Todos os grupos' : (grupos.find(g => g.id === v)?.descricao || 'Grupo')}</SelectValue></SelectTrigger>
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

        {temRecursoApi(totais?.api, 7) && (
          <FiltroFornecedor valor={fornecedor} onChange={setFornecedor} disabled={loading} />
        )}

        <div className="inline-flex rounded-md border overflow-hidden text-xs">
          {([['', 'Todos'], ['alterado', 'Benefício alterado'], ['perdeu', 'Perdeu'], ['ganhou', 'Ganhou']] as [FiltroBeneficio, string][]).map(([v, label]) => (
            <button
              key={v || 'todos'}
              onClick={() => setBeneficio(v)}
              className={`h-8 px-2.5 border-r last:border-0 ${beneficio === v ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}
            >
              {label}
            </button>
          ))}
        </div>

        {ajustador && (
          <label
            title={`${todasLojas
              ? 'Marcado: o preço marcado (ou desmarcado) numa loja vale para todas as lojas, inclusive as inativas, e o envio troca em todas. Desmarque para trabalhar o preço de cada loja.'
              : 'Desmarcado: cada loja tem o seu preço novo (abra as lojas do produto para editar cada uma). Marque para usar o mesmo preço em todas.'}\nConfiguração do Retaguarda: ${precoUnicoConfig ? 'mesmo preço em todas as filiais' : 'preço por filial'} (CONFIG.PRECOS_FILIAIS = ${totais?.ajustador_precos_filiais ?? 0}).`}
            className={`inline-flex items-center gap-1.5 h-8 px-2 text-xs border rounded-md cursor-pointer select-none whitespace-nowrap ${todasLojas ? 'border-indigo-500 bg-indigo-50 text-indigo-900 font-semibold' : 'text-muted-foreground hover:text-foreground'}`}>
            <input type="checkbox" checked={todasLojas}
              onChange={e => setPrecoIgualManual(e.target.checked)} />
            <Link2 className="h-3.5 w-3.5" /> Preço igual em todas as lojas
          </label>
        )}
        {(t?.filiais_ativas ?? 0) > 1 && (
          <button onClick={() => { setAbrirTodasLojas(v => !v); setLojasAbertas({}); }}
            title="Mostra (ou esconde), embaixo de cada produto, uma linha por loja ativa com o cálculo, o sugerido e o preço novo da loja"
            className={`inline-flex items-center gap-1.5 h-8 px-2 text-xs border rounded-md whitespace-nowrap ${abrirTodasLojas ? 'border-indigo-500 bg-indigo-50 text-indigo-900 font-semibold' : 'text-muted-foreground hover:text-foreground'}`}>
            <ChevronRight className={`h-3.5 w-3.5 transition-transform ${abrirTodasLojas ? 'rotate-90' : ''}`} />
            {abrirTodasLojas ? 'Fechar lojas' : 'Abrir lojas de todos'}
          </button>
        )}

        <button
          onClick={() => setShowFilters(v => !v)}
          className={`inline-flex items-center gap-1.5 h-8 px-2.5 text-xs border rounded-md ${showFilters || hasFilters ? 'bg-primary text-primary-foreground border-primary' : 'text-muted-foreground hover:text-foreground'}`}
        >
          <SlidersHorizontal className="h-3.5 w-3.5" /> Filtros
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
              <SelectTrigger className="w-36 h-9 bg-background"><SelectValue>{(v: string) => !v || v === 'all' ? 'Todas' : `${v} — ${CURVA_GIRO[v]?.label ?? ''}`}</SelectValue></SelectTrigger>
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
              {/* 1ª linha: colunas soltas (2 linhas de altura) e os grupos antes → depois */}
              <tr>
                <Th rowSpan={2} col="produto" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-left align-bottom min-w-[200px]">Produto</Th>
                <Th rowSpan={2} col="curva" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-left align-bottom" title="Curva de giro">Cv</Th>
                <Th rowSpan={2} col="aliquota_cbs" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-left align-bottom">{regimeSimples ? 'CST' : 'cClass'}</Th>
                <Th rowSpan={2} sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-left align-bottom" title="Benefício de CBS/IBS em 2027 comparado com o PIS/COFINS de hoje">Benef.</Th>
                <Th rowSpan={2} col="venda_30d" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-right align-bottom" title="Venda dos últimos 30 dias">Vd 30d</Th>
                <ThGrupo colSpan={2} title="Tributo sobre a venda: PIS/COFINS de hoje → CBS+IBS de 2027">Tributo</ThGrupo>
                <ThGrupo colSpan={ajustador ? 3 : 2} title="Margem CLD: hoje → 2027 no preço atual → 2027 no preço novo">Margem</ThGrupo>
                <ThGrupo colSpan={ajustador ? 3 : 2} title="Preço: atual → sugerido → novo (o que vai para o Retaguarda)">Preço</ThGrupo>
                <Th rowSpan={2} col="variacao_perc" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-right align-bottom border-l" title="Variação do preço sugerido sobre o atual">Var.</Th>
                {stAtivo && (
                  <ThGrupo colSpan={3} title="Filial não optante do ROT ST: ST paga na compra (crédito) contra o ICMS efetivo da venda. Só informativo: não entra na margem, na sugestão, no impacto nem no envio.">ST (não ROT)</ThGrupo>
                )}
                {ajustador && (
                  <Th rowSpan={2} sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-left align-bottom border-l bg-indigo-50/60">Ajuste</Th>
                )}
                <Th rowSpan={2} col="impacto_mensal" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-right align-bottom border-l" title="Impacto mensal no lucro (venda 30d × diferença de lucro)">Impacto</Th>
              </tr>
              <tr>
                <Th sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-right border-l" title={regimeSimples ? 'PIS/COFINS no DAS' : 'PIS + COFINS a pagar hoje'}>PIS/COF</Th>
                <Th sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-right"
                  title={regimeSimples ? 'CBS + IBS no DAS' : 'Débito de CBS + IBS na venda menos o crédito da última compra'}><Seta />CBS+IBS</Th>
                <Th col="margem_hoje" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-right border-l" title="Margem CLD hoje">Hoje</Th>
                <Th col="margem_2027" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-right" title="Margem CLD 2027 no preço atual"><Seta />2027</Th>
                {ajustador && (
                  <Th sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-right bg-indigo-50/60" title="Margem 2027 no preço novo"><Seta />Nova</Th>
                )}
                <Th col="preco" sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-right border-l" title="Preço da loja. Clique no preço (ou na calculadora ao lado do produto) para ver o cálculo completo embaixo do produto.">Atual</Th>
                <Th sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-right" title="Preço que mantém a margem (ou atinge a margem-alvo), arredondado para cima no centavo"><Seta />Sugerido</Th>
                {ajustador && (
                  <Th sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-right bg-indigo-50/60" title="Preço que será enviado ao Retaguarda. Enter grava; vazio desmarca."><Seta />Novo</Th>
                )}
                {stAtivo && (<>
                  <Th sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-right border-l" title="ST paga na última compra com ST, por unidade (CRED_ST_VALOR ÷ quantidade)">Crédito</Th>
                  <Th sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-right" title="ICMS efetivo da venda: preço (novo, se marcado) × base efetiva × alíquota efetiva">Efetivo</Th>
                  <Th sortKey={sortKey} sortDir={sortDir} onSort={toggleSort} className="text-right" title="Crédito − Efetivo. Verde: positivo; vermelho: negativo">Saldo</Th>
                </>)}
              </tr>
            </thead>
            <tbody>
              {items.length === 0 ? (
                <tr><td colSpan={colSpan} className="text-center text-muted-foreground py-12">{loading ? 'Calculando...' : giroPendente && !(credPresumidoPadrao && giroPendente === 'vazio') ? 'Aguardando o primeiro processamento do giro' : 'Nenhum produto encontrado'}</td></tr>
              ) : items.map((item) => {
                const linhas = linhasDoProduto(item);
                const lojasAbas = linhas.map(l => ({ filial: l.filial, preco: l.preco }));
                const aberto = expandido?.id === item.id_dadospro ? expandido : null;
                const td = 'py-1 px-1.5 border-b';

                // Preço novo / margem nova / situação de uma linha (loja da tela ou outra):
                // cada uma vai no seu grupo (Margem → Nova, Preço → Novo, Ajuste)
                const dadosAjuste = (l: Linha) => {
                  const k = chaveLinha(l);
                  const rasc = rascunhoDe(l);
                  const texto = edits[k];
                  const precoTela = texto !== undefined ? parsePreco(texto) : rasc?.preco_novo ?? null;
                  const margemNova = precoTela != null && precoTela > 0 ? margemNoPreco(l, precoTela) : null;
                  return { k, rasc, texto, precoTela, margemNova };
                };

                const celulaMargemNova = (l: Linha) => {
                  const { margemNova } = dadosAjuste(l);
                  return (
                    <td className={`${td} text-right bg-indigo-50/30`}>
                      {margemNova != null
                        ? <><Seta /><MargemCell value={margemNova} base={l.margem_hoje} forte /></>
                        : <span className="text-muted-foreground">—</span>}
                    </td>
                  );
                };

                // Saldo ST da loja da tela; preço = o novo digitado/marcado, senão o atual
                const celulasST = (l: Linha, st: GiroSimST | undefined) => {
                  if (!stAtivo) return null;
                  if (!st) return (<><td className={`${td} border-l`} /><td className={td} /><td className={td} /></>);
                  const { precoTela } = dadosAjuste(l);
                  const preco = precoTela != null && precoTela > 0 ? precoTela : l.preco;
                  const semPreco = !(preco > 0);
                  const { efetivo, saldo } = saldoST(st, preco);
                  const cor = semPreco || Math.abs(saldo) < 0.005 ? 'bg-white text-black'
                    : saldo > 0 ? 'bg-[#00A800] text-white' : 'bg-red-600 text-white';
                  const dica = `MVA ${fmtPct(st.mva)} | Crédito ${st.credito != null ? fmt2(st.credito) : '—'}`
                    + ` | Efetivo ${efetivo != null ? fmt2(efetivo) : '—'} (${fmtPct(st.efet_aliquota)} × base ${fmtPct(st.efet_base)} × ${fmt2(preco)})`
                    + ` | Saldo ${semPreco ? '—' : fmt2(saldo)}`
                    + (st.data_nf ? `\nCrédito da compra de ${st.data_nf.split('-').reverse().join('/')}` : '\nSem compra com ST')
                    + '\nSó informativo: não entra na margem, na sugestão, no impacto nem no envio.';
                  return (<>
                    <td className={`${td} text-right font-mono border-l`} title={dica}>{st.credito != null ? fmt2(st.credito) : ''}</td>
                    <td className={`${td} text-right font-mono`} title={dica}>{efetivo != null && !semPreco ? fmt2(efetivo) : ''}</td>
                    <td className={`${td} text-right font-mono`} title={dica}>
                      <span className={`inline-block min-w-[3.25rem] rounded px-1 font-semibold ${cor}`}>{semPreco ? '—' : fmt2(saldo)}</span>
                    </td>
                  </>);
                };

                const celulaAjuste = (l: Linha) => {
                  const { rasc } = dadosAjuste(l);
                  return (
                    <td className={`${td} border-l bg-indigo-50/30`}>
                      <AjusteStatus
                        item={l}
                        rascunho={rasc}
                        filialAtual={l.filial}
                        onHistorico={() => setHistorico(item)}
                        onRegravar={rasc && podeEditar ? () => gravar([{ linha: l, preco: rasc.preco_novo, irmas: linhas }]) : undefined}
                      />
                    </td>
                  );
                };

                const celulaPrecoNovo = (l: Linha) => {
                  const { k, rasc, texto } = dadosAjuste(l);
                  return (
                    <>
                      <td className="py-0.5 px-1.5 border-b bg-indigo-50/30">
                        <div className="flex items-center justify-end gap-0.5">
                          <Seta />
                          <input
                            value={texto ?? (rasc ? fmt2(rasc.preco_novo) : '')}
                            placeholder={l.preco_sugerido != null ? fmt2(l.preco_sugerido) : ''}
                            disabled={!podeEditar || !!salvando[k]}
                            title={todasLojas ? 'Preço igual em todas as lojas: vale para todas' : `Preço novo da loja ${l.filial}`}
                            onChange={e => setEdits(ed => ({ ...ed, [k]: e.target.value }))}
                            onBlur={() => confirmarEdicao(l, linhas)}
                            onKeyDown={e => {
                              if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                              if (e.key === 'Escape') setEdits(ed => { const n = { ...ed }; delete n[k]; return n; });
                            }}
                            className={`w-[4.5rem] h-6 rounded border px-1 text-right font-mono text-xs bg-white outline-none focus:border-indigo-500 disabled:opacity-60 ${rasc ? 'border-indigo-400 font-semibold' : 'border-input'}`}
                          />
                          {salvando[k] ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
                          ) : l.preco_sugerido != null && !rasc ? (
                            <button title={todasLojas ? 'Usar o preço sugerido (em todas as lojas)' : 'Usar o preço sugerido'} disabled={!podeEditar}
                              onClick={() => gravar([{ linha: l, preco: l.preco_sugerido as number, irmas: linhas }])}
                              className="h-5 w-5 inline-flex items-center justify-center rounded text-indigo-700 hover:bg-indigo-100 disabled:opacity-40">
                              <CornerDownLeft className="h-3.5 w-3.5" />
                            </button>
                          ) : rasc ? (
                            <button title={todasLojas ? 'Desmarcar (em todas as lojas)' : 'Desmarcar'} disabled={!podeEditar}
                              onClick={() => gravar([{ linha: l, preco: 0, irmas: linhas }])}
                              className="h-5 w-5 inline-flex items-center justify-center rounded text-muted-foreground hover:bg-muted disabled:opacity-40">
                              <X className="h-3.5 w-3.5" />
                            </button>
                          ) : <span className="w-5" />}
                        </div>
                      </td>
                    </>
                  );
                };

                const botaoPreco = (l: Linha) => {
                  const sel = aberto?.filial === l.filial;
                  return (
                    <button onClick={() => abrirDetalhe(item.id_dadospro, l.filial)}
                      title={`Ver o cálculo completo da loja ${l.filial} embaixo do produto`}
                      className={`inline-flex items-center gap-0.5 rounded px-1 font-mono hover:bg-indigo-100 hover:text-indigo-900 ${sel ? 'bg-indigo-600 text-white hover:bg-indigo-700 hover:text-white' : 'text-indigo-900 underline decoration-dotted underline-offset-2'}`}>
                      <ChevronRight className={`h-3 w-3 transition-transform ${sel ? 'rotate-90' : ''}`} />
                      {fmt2(l.preco)}
                    </button>
                  );
                };

                // Botão explícito para abrir/fechar o cálculo completo da loja embaixo do produto
                const botaoCalculo = (l: Linha) => {
                  const sel = aberto?.filial === l.filial;
                  return (
                    <button onClick={() => abrirDetalhe(item.id_dadospro, l.filial)}
                      title={`${sel ? 'Fechar' : 'Ver'} o cálculo completo da loja ${l.filial} (CLD de hoje, CBS/IBS 2027 e preço sugerido)`}
                      className={`shrink-0 inline-flex items-center justify-center h-5 w-5 rounded border ${sel ? 'border-indigo-600 bg-indigo-600 text-white' : 'border-indigo-200 bg-white text-indigo-700 hover:bg-indigo-100'}`}>
                      <Calculator className="h-3 w-3" />
                    </button>
                  );
                };

                const principal = linhas[0];
                const outrasLinhas = linhas.slice(1);
                const lojasVisiveis = outrasLinhas.length > 0 && (abrirTodasLojas || !!lojasAbertas[item.id_dadospro]);
                // resumo das outras lojas no botão (visível com as lojas fechadas)
                const nMarcadasOutras = outrasLinhas.filter(l => rascunhoDe(l)).length;
                const nPrecoDiferente = outrasLinhas.filter(l => Math.abs(l.preco - item.preco) >= 0.005).length;
                return (
                <Fragment key={item.id_dadospro}>
                <tr className={`hover:bg-muted/40 ${aberto ? 'bg-indigo-50/60' : item.alterado_retaguarda ? 'bg-red-50/70' : item.beneficio === 'perdeu' ? 'bg-red-50/50' : item.beneficio === 'ganhou' ? 'bg-green-50/50' : ''}`}>
                  <td className={`${td} font-medium max-w-[300px]`} title={`${item.cod_pro ? item.cod_pro + ' · ' : ''}${item.produto} · ${item.secao} · ${item.grupo}`}>
                    <div className="flex items-center gap-1 min-w-0">
                    {botaoCalculo(principal)}
                    {outrasLinhas.length > 0 && (
                      <button
                        onClick={() => setLojasAbertas(a => ({ ...a, [item.id_dadospro]: !lojasVisiveis }))}
                        title={`${lojasVisiveis ? 'Fechar' : 'Abrir'} as outras ${outrasLinhas.length} loja(s) do produto${nPrecoDiferente ? ` · ${nPrecoDiferente} com preço diferente` : ''}${nMarcadasOutras ? ` · ${nMarcadasOutras} com preço marcado` : ''}`}
                        className={`shrink-0 inline-flex items-center gap-0.5 rounded border px-1 h-5 text-[10px] font-semibold ${lojasVisiveis ? 'border-indigo-500 bg-indigo-600 text-white' : nMarcadasOutras ? 'border-indigo-300 bg-indigo-50 text-indigo-800' : nPrecoDiferente ? 'border-amber-300 bg-amber-50 text-amber-800' : 'border-gray-200 text-muted-foreground hover:bg-muted'}`}>
                        <ChevronRight className={`h-3 w-3 transition-transform ${lojasVisiveis ? 'rotate-90' : ''}`} />
                        {outrasLinhas.length + 1}L
                        {nMarcadasOutras > 0 && <span title="Lojas com preço marcado">·{nMarcadasOutras}✓</span>}
                        {nPrecoDiferente > 0 && !nMarcadasOutras && <span title="Lojas com preço diferente">≠</span>}
                      </button>
                    )}
                    <div className="truncate">
                      {item.cod_pro && <span className="mr-1 font-mono font-normal text-[10px] text-muted-foreground">{item.cod_pro}</span>}
                      {item.produto}
                      {item.icms_presumido && (
                        <span className="ml-1 rounded bg-amber-50 border border-amber-300 px-1 text-[9px] font-semibold text-amber-800" title="Sem nota de entrada: crédito de ICMS presumido (custo × % do CST) nos parâmetros">ICMS pres.</span>
                      )}
                      {item.fornecedor_simples && (
                        <span className="ml-1 rounded bg-indigo-50 border border-indigo-200 px-1 text-[9px] font-semibold text-indigo-700" title="Última compra de fornecedor do Simples: crédito de CBS/IBS reduzido">SN</span>
                      )}
                      {item.preco_promocao != null && (
                        <span className="ml-1 rounded bg-pink-50 border border-pink-300 px-1 text-[9px] font-semibold text-pink-700"
                          title={`Em promoção a R$ ${fmt2(item.preco_promocao)}. O cálculo usa o preço normal (R$ ${fmt2(item.preco)}); um preço novo enviado só vale quando a promoção terminar.`}>
                          PROMO {fmt2(item.preco_promocao)}
                        </span>
                      )}
                    </div>
                    </div>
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
                  {/* Tributo: PIS/COF hoje → CBS+IBS 2027 */}
                  <td className={`${td} text-right font-mono text-muted-foreground border-l`}>{fmt2(item.pis_cofins_pagar)}</td>
                  <td className={`${td} text-right font-mono whitespace-nowrap`} title={tituloIva(item)}>
                    <Seta /><span className={`font-semibold ${corTributo(item.pis_cofins_pagar, item.cbs_pagar)}`}>{fmt2(item.cbs_pagar)}</span>
                  </td>
                  {/* Margem: hoje → 2027 → nova */}
                  <td className={`${td} text-right border-l`}><MargemCell value={item.margem_hoje} /></td>
                  <td className={`${td} text-right whitespace-nowrap`}><Seta /><MargemCell value={item.margem_2027} base={item.margem_hoje} forte /></td>
                  {ajustador && celulaMargemNova(principal)}
                  {/* Preço: atual → sugerido → novo */}
                  <td className={`${td} text-right whitespace-nowrap border-l`}>
                    {linhas.length > 1 && <span className="mr-0.5 font-mono text-[10px] text-muted-foreground">L{filialAtual}</span>}
                    {botaoPreco(principal)}
                  </td>
                  <td className={`${td} text-right font-mono font-semibold whitespace-nowrap`}>
                    {item.preco_sugerido != null ? <><Seta />{fmt2(item.preco_sugerido)}</> : '—'}
                  </td>
                  {ajustador && celulaPrecoNovo(principal)}
                  <td className={`${td} text-right font-mono border-l ${(item.variacao_perc ?? 0) > 0.005 ? 'text-red-600' : (item.variacao_perc ?? 0) < -0.005 ? 'text-green-700' : ''}`}>
                    {item.variacao_perc != null ? `${item.variacao_perc > 0 ? '+' : ''}${fmtPct(item.variacao_perc)}` : '—'}
                  </td>
                  {celulasST(principal, item.st)}
                  {ajustador && celulaAjuste(principal)}
                  <td className={`${td} text-right font-mono border-l ${item.impacto_mensal < -0.005 ? 'text-red-600' : item.impacto_mensal > 0.005 ? 'text-green-700' : ''}`}>
                    {fmt2(item.impacto_mensal)}
                  </td>
                </tr>
                {/* Outras lojas ativas do produto: mesmo cálculo com o preço/custo de cada uma */}
                {lojasVisiveis && outrasLinhas.map(l => {
                  const f = l.loja as GiroSimPrecoFilial;
                  const diferente = Math.abs(l.preco - item.preco) >= 0.005;
                  return (
                    <tr key={`${item.id_dadospro}-L${l.filial}`} className="bg-slate-50/70 text-muted-foreground hover:bg-muted/40">
                      <td className={`${td} pl-5 text-[11px]`} colSpan={4}>
                        <span className="inline-flex items-center gap-1 align-middle">
                          {botaoCalculo(l)}
                          <span className="text-foreground/70">↳ Loja {l.filial}</span>
                        </span>
                        {diferente && <span className="ml-1 rounded border border-amber-300 bg-amber-50 px-1 text-[9px] font-semibold text-amber-800" title="Preço diferente da loja da tela">preço diferente</span>}
                      </td>
                      <td className={`${td} text-right font-mono`}>{f.venda_30d != null ? fmt2(f.venda_30d) : '—'}</td>
                      <td className={`${td} text-right font-mono border-l`}>{f.pis_cofins_pagar != null ? fmt2(f.pis_cofins_pagar) : '—'}</td>
                      <td className={`${td} text-right font-mono whitespace-nowrap`}>
                        {f.cbs_pagar != null
                          ? <><Seta /><span className={`font-semibold ${corTributo(f.pis_cofins_pagar, f.cbs_pagar)}`}>{fmt2(f.cbs_pagar)}</span></>
                          : '—'}
                      </td>
                      <td className={`${td} text-right border-l`}>{f.margem_hoje != null ? <MargemCell value={f.margem_hoje} /> : '—'}</td>
                      <td className={`${td} text-right whitespace-nowrap`}>
                        {f.margem_2027 != null ? <><Seta /><MargemCell value={f.margem_2027} base={f.margem_hoje} forte /></> : '—'}
                      </td>
                      {ajustador && celulaMargemNova(l)}
                      <td className={`${td} text-right whitespace-nowrap border-l`}>
                        <span className="mr-0.5 font-mono text-[10px]">L{l.filial}</span>
                        {botaoPreco(l)}
                      </td>
                      <td className={`${td} text-right font-mono font-semibold text-foreground whitespace-nowrap`}>
                        {f.preco_sugerido != null ? <><Seta />{fmt2(f.preco_sugerido)}</> : '—'}
                      </td>
                      {ajustador && celulaPrecoNovo(l)}
                      <td className={`${td} text-right font-mono border-l ${(f.variacao_perc ?? 0) > 0.005 ? 'text-red-600' : (f.variacao_perc ?? 0) < -0.005 ? 'text-green-700' : ''}`}>
                        {f.variacao_perc != null ? `${f.variacao_perc > 0 ? '+' : ''}${fmtPct(f.variacao_perc)}` : '—'}
                      </td>
                      {/* ST só da loja da tela (a tag é da filial selecionada) */}
                      {celulasST(l, undefined)}
                      {ajustador && celulaAjuste(l)}
                      <td className={`${td} text-right font-mono border-l ${(f.impacto_mensal ?? 0) < -0.005 ? 'text-red-600' : (f.impacto_mensal ?? 0) > 0.005 ? 'text-green-700' : ''}`}>
                        {f.impacto_mensal != null ? fmt2(f.impacto_mensal) : '—'}
                      </td>
                    </tr>
                  );
                })}
                {aberto && (
                  <tr>
                    <td colSpan={colSpan} className="border-b p-0">
                      <SimuladorDetalheLinha
                        item={item}
                        filialAtual={Number(filialAtual)}
                        filialSel={aberto.filial}
                        lojas={lojasAbas}
                        rascunho={rascunhoDe(principal)}
                        simPath={simPathFilial}
                        credSimples={param.credSimples}
                        credIcmsPres={param.credIcmsPres ? { p000: param.credPres000, p020: param.credPres020 } : undefined}
                        paramRtc={{ aliquotaCbs: num(param.aliquota, 10.4), ibsUf: num(param.ibsUf, 0.05), ibsMun: num(param.ibsMun, 0.05), cenario: param.cenario }}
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

      {loteAberto && (
        <AjusteLoteModal
          filial={filialAtual}
          todasLojas={todasLojas}
          destino={t?.ajustador_destino ?? 'fila'}
          carregar={carregarLote}
          onMarcar={marcarLote}
          onFechar={(acao) => {
            setLoteAberto(false);
            if (acao === 'nada') return;
            if (acao === 'enviar') setEnviarAposCarga(1);
            setRefresh(r => r + 1);
          }}
        />
      )}
      {enviarAberto && (
        <EnviarPrecosModal
          filial={filialAtual}
          marcados={marcados}
          marcadosOutrasLojas={t?.ajuste_marcados_outras ?? 0}
          alterados={t?.ajuste_alterados ?? 0}
          destino={t?.ajustador_destino ?? 'fila'}
          todasLojas={todasLojas}
          nomeProduto={(id) => items.find(i => i.id_dadospro === id)?.produto}
          agenda={podeAgendar && !agenda.pendente
            ? { agora: agenda.dados?.agora, toleranciaH: agenda.dados?.tolerancia_h ?? 2, onAgendado: agenda.reload }
            : undefined}
          onClose={(enviou) => { setEnviarAberto(false); if (enviou) setRefresh(r => r + 1); }}
        />
      )}

      {historico && (
        <HistoricoAjusteModal item={historico} onClose={() => setHistorico(null)} />
      )}
    </div>
  );
}

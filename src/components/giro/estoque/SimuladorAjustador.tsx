'use client';

// Ajustador de preço do Simulador CBS/IBS 2027: status da linha, envio para o
// Retaguarda (fila de atualização de preço ou troca direta) e histórico.
// Backend: POST /api/giro/simulador-cbs/enviar, GET /api/giro/simulador-cbs/historico
// (MVC_LOGIDOC, tabela GIRO_SIM_PRECO).

import { useEffect, useState } from 'react';
import {
  GiroSimuladorCBSItem, GiroSimAjuste, GiroSimEnvioResponse, GiroSimEnvioResultado,
  GiroSimHistoricoItem,
} from '@/types/giro';
import { apiFetchClient } from '@/lib/apiFetchClient';
import { qs } from '@/lib/utils';
import { X, Loader2, AlertTriangle, CheckCircle2, History, RefreshCw, Send, CalendarClock } from 'lucide-react';
import { AgendarPainel, agendaPadrao, fmtDataHoraServidor } from './AgendaEnvio';
import type { GiroSimAgendaResponse, GiroSimAgendamento } from '@/types/giro';

const fmt2 = (v: number) => v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function fmtData(iso: string | null): string {
  if (!iso) return '';
  const [d, h] = iso.split('T');
  const [a, m, dia] = d.split('-');
  return `${dia}/${m}/${a.slice(2)}${h ? ' ' + h.slice(0, 5) : ''}`;
}

// Margem 2027 (%) de um preço qualquer: custo CLD 2027 = coef_fixo + coef_preco × preço
export function margemNoPreco(item: { coef_fixo?: number; coef_preco?: number }, preco: number): number | null {
  if (item.coef_fixo == null || item.coef_preco == null || !(preco > 0)) return null;
  return (preco - item.coef_fixo - item.coef_preco * preco) * 100 / preco;
}

// Aceita "12,34", "1.234,56" e "12.34"
export function parsePreco(texto: string): number | null {
  const t = texto.trim().replace(/\s|R\$/g, '');
  if (!t) return null;
  const normal = t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t;
  const n = Number(normal);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

// Situação de ajuste de uma linha (produto na loja da tela ou numa das outras lojas)
export interface LinhaStatus {
  rascunho?:            GiroSimAjuste | null;
  envio?:               GiroSimAjuste | null;
  alterado_retaguarda?: boolean;
  motivo_alterado?:     string;
}

export function AjusteStatus({ item, rascunho, filialAtual, onHistorico, onRegravar }: {
  item: LinhaStatus;
  rascunho: GiroSimAjuste | null;
  filialAtual?: number;
  onHistorico: () => void;
  onRegravar?: () => void;
}) {
  const envio = item.envio ?? null;
  const alterado = !!item.alterado_retaguarda && !!rascunho && rascunho.id === item.rascunho?.id;
  // marcado em outra loja com a tag "preço igual em todas as lojas"
  const deOutraLoja = !!rascunho && !!filialAtual && rascunho.filial_origem > 0 && rascunho.filial_origem !== filialAtual;
  return (
    <div className="flex items-center gap-1 whitespace-nowrap">
      {alterado ? (
        <span className="inline-flex items-center gap-1 rounded border border-red-300 bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold text-red-700"
          title={`O Retaguarda alterou ${item.motivo_alterado || 'o produto'} depois da simulação de ${fmtData(rascunho?.data_hora ?? null)}. Confira o preço novo e grave de novo para poder enviar.`}>
          <AlertTriangle className="h-3 w-3" /> Recalcular
        </span>
      ) : rascunho ? (
        <span className="rounded border border-indigo-300 bg-indigo-50 px-1 py-0.5 text-[10px] font-semibold text-indigo-700"
          title={`Marcado em ${fmtData(rascunho.data_hora)}${deOutraLoja ? ` na loja ${rascunho.filial_origem} (preço igual em todas as lojas)` : ''} · ainda não enviado`}>
          Marcado{deOutraLoja ? ` L${rascunho.filial_origem}` : ''}
        </span>
      ) : null}
      {alterado && onRegravar && (
        <button onClick={onRegravar} title="Gravar de novo com os dados atuais do Retaguarda"
          className="h-5 w-5 inline-flex items-center justify-center rounded text-red-700 hover:bg-red-100">
          <RefreshCw className="h-3 w-3" />
        </button>
      )}
      {envio && (
        <span className={`rounded border px-1.5 py-0.5 text-[10px] ${envio.aplicado ? 'border-green-300 bg-green-50 text-green-700' : 'border-gray-200 text-muted-foreground'}`}
          title={`${envio.situacao === 'F' ? `Enviado para a lista de atualização (dígito ${envio.circular_digito})` : 'Trocado direto no cadastro'} em ${fmtData(envio.data_envio)} · R$ ${fmt2(envio.preco_novo)}${envio.aplicado ? ' · preço já aplicado' : ' · aguardando aplicar no Retaguarda'}`}>
          {envio.situacao === 'F' ? 'Fila' : 'Troc.'} {fmtData(envio.data_envio).slice(0, 5)}{envio.aplicado ? ' ✓' : ''}
        </span>
      )}
      {(rascunho || envio) && (
        <button onClick={onHistorico} title="Histórico de ajustes do produto"
          className="h-5 w-5 inline-flex items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground">
          <History className="h-3 w-3" />
        </button>
      )}
    </div>
  );
}

const STATUS_LABEL: Record<GiroSimEnvioResultado['status'], [string, string]> = {
  enviado:         ['Enviados', 'text-green-700'],
  preco_diferente: ['Lojas com preço diferente hoje (não enviados)', 'text-amber-700'],
  pendente:        ['Já pendentes na lista (troca direta não feita)', 'text-amber-700'],
  alterado:        ['Alterados no Retaguarda (recalcular)', 'text-red-700'],
  sem_alteracao:   ['Já estavam no preço novo', 'text-muted-foreground'],
  nao_encontrado:  ['Não encontrados', 'text-muted-foreground'],
  erro:            ['Erro', 'text-red-700'],
};

// Rascunhos por chamada: o MVC processa em lotes (limite/apos_id) para não passar do
// tempo do proxy (~100 s) em envios grandes; MVC antigo ignora e manda tudo de uma vez.
const LOTE_ENVIO = 400;

class DestinoMudouError extends Error {}

// Junta resultados por ID do rascunho (reenvio substitui o resultado anterior)
function juntarResultados(antes: GiroSimEnvioResultado[] | null, novos: GiroSimEnvioResultado[]): GiroSimEnvioResultado[] {
  const m = new Map<number, GiroSimEnvioResultado>();
  for (const r of antes ?? []) m.set(r.id, r);
  for (const r of novos) m.set(r.id, r);
  return Array.from(m.values());
}

export function EnviarPrecosModal({ filial, marcados, marcadosOutrasLojas = 0, alterados, destino, todasLojas, nomeProduto, agenda, onClose }: {
  filial: string;
  marcados: number;
  marcadosOutrasLojas?: number; // produtos marcados só em outras lojas (preço por loja): não vão com a tag ligada
  alterados: number;
  destino: 'fila' | 'direto';   // o que a tela mostrou; o MVC recusa o envio se o CONFIG mudou
  todasLojas: boolean;          // tag "preço igual em todas as lojas" (ou CONFIG.PRECOS_FILIAIS = 0)
                                // desligada: envia as marcações de todas as lojas, cada uma na sua loja
  nomeProduto: (idDadospro: number) => string | undefined;
  // MVC com agendamento (contrato 5) e sem outro pendente na loja: oferece "Agendar"
  agenda?: { agora?: string; toleranciaH: number; onAgendado: () => void };
  onClose: (enviou: boolean) => void;
}) {
  const [enviando, setEnviando] = useState(false);
  const [modo, setModo] = useState<'agora' | 'agendar'>('agora');
  const [quando, setQuando] = useState(() => agendaPadrao(agenda?.agora));
  const [forcarAg, setForcarAg] = useState(false);
  const [agendado, setAgendado] = useState<GiroSimAgendamento | null>(null);
  const [progresso, setProgresso] = useState<{ feitos: number; total: number } | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [destinoMudou, setDestinoMudou] = useState(false);
  const [resultados, setResultados] = useState<GiroSimEnvioResultado[] | null>(null);

  const chamar = async (corpo: Record<string, unknown>): Promise<GiroSimEnvioResponse> => {
    const resp = await apiFetchClient<GiroSimEnvioResponse>('/api/giro/simulador-cbs/enviar', {
      method: 'POST',
      body: JSON.stringify({ filial: Number(filial), destino_esperado: destino, ...corpo }),
    });
    if (!resp.ok) {
      if (resp.codigo === 'destino_mudou') throw new DestinoMudouError(resp.erro || 'A configuração do Retaguarda mudou');
      throw new Error(resp.erro || 'Falha no envio');
    }
    return resp;
  };

  const executar = async (passo: () => Promise<void>) => {
    setEnviando(true); setErro(null);
    try {
      await passo();
    } catch (e) {
      if (e instanceof DestinoMudouError) setDestinoMudou(true);
      setErro(e instanceof Error ? e.message : String(e));
    } finally {
      setEnviando(false); setProgresso(null);
    }
  };

  // Envio de todas as marcações, em lotes. Repetir é seguro: o que já foi enviado
  // deixa de ser rascunho e não volta; o que ficou (pendente, alterado) é reavaliado.
  const enviar = () => executar(async () => {
    const base = todasLojas ? { filiais: 'todas' } : { filiais: 'propria', todas_lojas: true };
    let aposId = 0, feitos = 0, digito = 0;
    setProgresso({ feitos: 0, total: marcados });
    for (let volta = 0; volta < 500; volta++) {
      const resp = await chamar({ todos: true, ...base, limite: LOTE_ENVIO, apos_id: aposId, ...(digito ? { digito } : {}) });
      const lote = resp.resultados ?? [];
      setResultados(prev => juntarResultados(prev ?? [], lote));
      feitos += lote.length;
      if (resp.digito) digito = resp.digito;   // mesma lista de atualização em todos os lotes
      setProgresso({ feitos, total: Math.max(marcados, feitos + (resp.restantes ?? 0)) });
      if (resp.ultimo_id == null || !resp.restantes || resp.ultimo_id <= aposId) break;
      aposId = resp.ultimo_id;
    }
  });

  // Troca direta com lojas em preços diferentes: o operador confirma igualar todas
  const forcarIgual = (ids: number[]) => executar(async () => {
    let feitos = 0;
    setProgresso({ feitos: 0, total: ids.length });
    for (let i = 0; i < ids.length; i += LOTE_ENVIO) {
      const resp = await chamar({ ids: ids.slice(i, i + LOTE_ENVIO), filiais: 'todas', forcar_preco_igual: true });
      setResultados(prev => juntarResultados(prev, resp.resultados ?? []));
      feitos += Math.min(LOTE_ENVIO, ids.length - i);
      setProgresso({ feitos, total: ids.length });
    }
  });

  const agendar = () => executar(async () => {
    const resp = await apiFetchClient<GiroSimAgendaResponse>('/api/giro/simulador-cbs/agenda', {
      method: 'POST',
      body: JSON.stringify({ filial: Number(filial), data_hora: `${quando.data}T${quando.hora}`, todas_lojas: todasLojas,
        destino_esperado: destino, forcar_preco_igual: destino === 'direto' && todasLojas && forcarAg }),
    });
    if (!resp.ok) {
      if (resp.codigo === 'destino_mudou') throw new DestinoMudouError(resp.erro || 'A configuração do Retaguarda mudou');
      throw new Error(resp.erro || 'Falha ao agendar');
    }
    setAgendado(resp.agendamento ?? null);
    agenda?.onAgendado();
  });

  const lista = resultados ?? [];
  const nEnviados = lista.filter(r => r.status === 'enviado').length;
  const grupos = new Map<GiroSimEnvioResultado['status'], GiroSimEnvioResultado[]>();
  for (const r of lista) grupos.set(r.status, [...(grupos.get(r.status) ?? []), r]);
  const difs = grupos.get('preco_diferente') ?? [];
  // Enviados com promoção ativa em alguma loja (o MVC avisa na mensagem): o preço
  // novo foi guardado como preço normal e só entra quando a promoção terminar
  const emPromocao = lista.filter(r => r.status === 'enviado' && /promoc/i.test(r.mensagem ?? ''));
  const fechar = () => { if (!enviando) onClose(!!resultados); };

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={fechar}>
      <div className="bg-white rounded-xl shadow-xl w-full max-w-lg max-h-[85vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-4 py-3 border-b">
          <h2 className="font-semibold">{resultados ? 'Resultado do envio' : 'Enviar preços marcados'}</h2>
          <button onClick={fechar} disabled={enviando}><X className="h-4 w-4" /></button>
        </div>

        <div className="p-4 overflow-auto text-sm space-y-3">
          {destinoMudou ? (
            <div className="rounded border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800 space-y-1">
              <p className="flex items-center gap-1.5 font-semibold"><AlertTriangle className="h-4 w-4" /> Nada foi enviado{resultados ? ' neste lote' : ''}</p>
              <p>{erro}</p>
              <p>Recarregue a tela para ver o destino atual antes de enviar.</p>
            </div>
          ) : agendado ? (
            <div className="space-y-2">
              <p className="flex items-center gap-2 text-green-800">
                <CalendarClock className="h-4 w-4" /> Envio agendado para <b>{fmtDataHoraServidor(agendado.data_hora, true)}</b> (hora do servidor da loja).
              </p>
              <p className="text-xs text-muted-foreground">Até lá dá para marcar, desmarcar ou cancelar o agendamento. O resultado aparece na barra do ajustador.</p>
            </div>
          ) : !resultados ? (
            <>
              {agenda && (
                <div className="inline-flex rounded-md border overflow-hidden text-xs">
                  {([['agora', 'Enviar agora'], ['agendar', 'Agendar']] as const).map(([v, l]) => (
                    <button key={v} onClick={() => setModo(v)} disabled={enviando}
                      className={`h-7 px-3 border-r last:border-0 ${modo === v ? 'bg-indigo-600 text-white' : 'text-muted-foreground hover:text-foreground'}`}>{l}</button>
                  ))}
                </div>
              )}
              {agenda && modo === 'agendar' && (
                <AgendarPainel agora={agenda.agora} toleranciaH={agenda.toleranciaH} valor={quando} onChange={setQuando}
                  destino={destino} todasLojas={todasLojas} forcar={forcarAg} onForcar={setForcarAg} />
              )}
              <p>
                <span className="font-semibold">{marcados}</span> {todasLojas ? `produto(s) marcado(s) na loja ${filial}` : 'marcação(ões) de preço nas lojas'}.{' '}
                {destino === 'fila'
                  ? 'Os preços vão para a Lista de Atualização de Preço do Retaguarda, onde são conferidos e aplicados.'
                  : 'Os preços serão trocados direto no cadastro do produto (o Retaguarda não usa lista de atualização).'}
              </p>
              {alterados > 0 && (
                <p className="rounded border border-red-200 bg-red-50 px-2 py-1.5 text-xs text-red-800">
                  {alterados} produto(s) foram alterados no Retaguarda depois da simulação e não serão enviados até serem gravados de novo.
                </p>
              )}
              {todasLojas && marcadosOutrasLojas > 0 && (
                <p className="rounded border border-amber-200 bg-amber-50 px-2 py-1.5 text-xs text-amber-900">
                  {marcadosOutrasLojas} produto(s) têm preço marcado só em outras lojas (preço por loja) e não vão neste envio,
                  que leva as marcações da loja {filial} para todas. Para enviá-los cada um na sua loja, desligue
                  &quot;Preço igual em todas as lojas&quot;.
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                {destino === 'direto'
                  ? 'Produto que já tem preço pendente na lista de atualização (ex.: entrada de nota) não é trocado, para a lista não sobrescrever o preço novo.'
                  : 'Produto que já tem preço pendente na lista de atualização (ex.: entrada de nota) entra de novo no fim da lista: o Retaguarda processa na ordem e o último que entrou é o que vale.'}
              </p>

              <p className="rounded border bg-muted/40 px-2 py-1.5 text-xs">
                {todasLojas
                  ? <><b>Preço igual em todas as lojas</b>: a troca vale para todas as lojas que têm o produto.{destino === 'direto' && ' Se alguma loja estiver hoje com preço diferente, o produto volta para você confirmar antes de igualar.'}</>
                  : <><b>Preço por loja</b>: cada loja recebe o preço marcado nela (inclusive as marcadas nas linhas das outras lojas).</>}
              </p>
              {erro && <p className="text-xs text-red-700">{erro}</p>}
            </>
          ) : (
            <>
              <p className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-green-600" />
                {nEnviados} produto(s) {destino === 'direto' ? 'com preço trocado' : 'enviado(s) para a lista de atualização de preço'}.
              </p>
              {erro && (
                <p className="rounded border border-red-200 bg-red-50 px-2 py-1.5 text-xs text-red-800">
                  O envio parou antes do fim: {erro}. O que já foi enviado está gravado; &quot;Enviar o restante&quot; continua de onde parou.
                </p>
              )}
              {emPromocao.length > 0 && (
                <div className="rounded border border-pink-300 bg-pink-50 px-2 py-2 text-xs text-pink-900 space-y-1">
                  <p>
                    <b>{emPromocao.length} produto(s)</b> estão em promoção: o preço novo ficou guardado como preço normal
                    e só passa a valer quando a promoção terminar (mesma regra do Retaguarda).
                  </p>
                  <ul className="space-y-0.5">
                    {emPromocao.slice(0, 20).map(r => (
                      <li key={r.id}>{(r.id_dadospro && nomeProduto(r.id_dadospro)) || `#${r.id_dadospro ?? r.id}`}</li>
                    ))}
                    {emPromocao.length > 20 && <li>... e mais {emPromocao.length - 20}</li>}
                  </ul>
                </div>
              )}
              {difs.length > 0 && (
                <div className="rounded border border-amber-300 bg-amber-50 px-2 py-2 text-xs text-amber-900 space-y-1.5">
                  <p>
                    <b>{difs.length} produto(s)</b> estão hoje com preço diferente entre as lojas. A troca direta deixa todas as lojas
                    no preço marcado. Confirme para igualar, ou desligue &quot;Preço igual em todas as lojas&quot; e envie por loja.
                  </p>
                  <button onClick={() => forcarIgual(difs.map(r => r.id))} disabled={enviando}
                    className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-50">
                    {enviando ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                    Igualar o preço em todas as lojas ({difs.length})
                  </button>
                </div>
              )}
              {Array.from(grupos.entries()).filter(([st]) => st !== 'enviado').map(([st, itens]) => (
                <div key={st}>
                  <p className={`text-xs font-semibold ${STATUS_LABEL[st]?.[1] ?? ''}`}>{STATUS_LABEL[st]?.[0] ?? st} ({itens.length})</p>
                  <ul className="mt-1 space-y-0.5 text-xs">
                    {itens.slice(0, 50).map(r => (
                      <li key={r.id} className="text-muted-foreground">
                        <span className="text-foreground">{(r.id_dadospro && nomeProduto(r.id_dadospro)) || `#${r.id_dadospro ?? r.id}`}</span>: {r.mensagem}
                      </li>
                    ))}
                    {itens.length > 50 && <li className="text-muted-foreground">... e mais {itens.length - 50}</li>}
                  </ul>
                </div>
              ))}
            </>
          )}
          {enviando && progresso && progresso.total > LOTE_ENVIO && (
            <div className="space-y-1">
              <div className="h-1.5 rounded bg-muted overflow-hidden">
                <div className="h-full bg-indigo-600 transition-all" style={{ width: `${Math.min(100, progresso.feitos * 100 / progresso.total)}%` }} />
              </div>
              <p className="text-[11px] text-muted-foreground">{progresso.feitos} de {progresso.total} processados...</p>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 px-4 py-3 border-t">
          {destinoMudou ? (
            <button onClick={() => onClose(true)} className="inline-flex items-center gap-1.5 h-9 px-4 text-sm rounded-md bg-primary text-primary-foreground">
              <RefreshCw className="h-4 w-4" /> Recarregar a tela
            </button>
          ) : agendado ? (
            <button onClick={() => onClose(false)} className="h-9 px-4 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700">Fechar</button>
          ) : !resultados && modo === 'agendar' ? (
            <>
              <button onClick={() => onClose(false)} disabled={enviando} className="h-9 px-3 text-sm text-muted-foreground">Cancelar</button>
              <button onClick={agendar} disabled={enviando || !quando.data || !quando.hora}
                className="inline-flex items-center gap-2 h-9 px-4 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">
                {enviando ? <Loader2 className="h-4 w-4 animate-spin" /> : <CalendarClock className="h-4 w-4" />} Agendar envio
              </button>
            </>
          ) : !resultados ? (
            <>
              <button onClick={() => onClose(false)} disabled={enviando} className="h-9 px-3 text-sm text-muted-foreground">Cancelar</button>
              <button onClick={enviar} disabled={enviando || marcados === 0}
                className="inline-flex items-center gap-2 h-9 px-4 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">
                {enviando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                {destino === 'fila' ? 'Enviar para a lista de preço' : 'Trocar preços'}
              </button>
            </>
          ) : (
            <>
              {erro && (
                <button onClick={enviar} disabled={enviando} className="inline-flex items-center gap-1.5 h-9 px-3 text-sm rounded-md border">
                  {enviando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />} Enviar o restante
                </button>
              )}
              <button onClick={() => onClose(true)} disabled={enviando} className="h-9 px-4 text-sm rounded-md bg-primary text-primary-foreground disabled:opacity-50">Fechar</button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

const SITUACAO_LABEL: Record<string, string> = { R: 'Marcado', F: 'Lista de preço', D: 'Troca direta' };

export function HistoricoAjusteModal({ item, onClose }: { item: GiroSimuladorCBSItem; onClose: () => void }) {
  const [dados, setDados] = useState<GiroSimHistoricoItem[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    // fk_id_pro/fk_cod_filial = cadastro do produto (SRQPRO), o mesmo em todas as lojas
    apiFetchClient<{ dados?: GiroSimHistoricoItem[]; ERRO?: string }>(`/api/giro/simulador-cbs/historico${qs({
      fk_id_pro: item.fk_id_pro, fk_cod_filial: item.fk_cod_filial,
    })}`)
      .then(r => { if (r.ERRO) setErro(r.ERRO); else setDados(r.dados ?? []); })
      .catch(e => setErro(String(e)));
  }, [item]);

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-xl w-full max-w-3xl max-h-[85vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-4 py-3 border-b">
          <h2 className="font-semibold text-sm">Histórico de ajustes · {item.produto}</h2>
          <button onClick={onClose}><X className="h-4 w-4" /></button>
        </div>
        <div className="p-4 overflow-auto">
          {erro ? <p className="text-sm text-red-700">{erro}</p>
            : dados === null ? <p className="text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="h-4 w-4 animate-spin" /> Carregando...</p>
            : dados.length === 0 ? <p className="text-sm text-muted-foreground">Sem registros.</p>
            : (
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-muted-foreground text-left">
                    <th className="py-1 font-medium">Filial</th>
                    <th className="py-1 font-medium">Situação</th>
                    <th className="py-1 font-medium text-right">Preço antes</th>
                    <th className="py-1 font-medium text-right">Preço novo</th>
                    <th className="py-1 font-medium text-right">Margem nova</th>
                    <th className="py-1 font-medium">Simulado</th>
                    <th className="py-1 font-medium">Enviado</th>
                  </tr>
                </thead>
                <tbody>
                  {dados.map(d => (
                    <tr key={d.id} className="border-t">
                      <td className="py-1">{d.filial}{d.filial_origem && d.filial_origem !== d.filial ? <span className="text-muted-foreground"> (de {d.filial_origem})</span> : null}</td>
                      <td className="py-1">{SITUACAO_LABEL[d.situacao] ?? d.situacao}{d.circular_digito ? ` · díg. ${d.circular_digito}` : ''}</td>
                      <td className="py-1 text-right font-mono">{fmt2(d.preco_simulado)}</td>
                      <td className="py-1 text-right font-mono font-semibold">{fmt2(d.preco_novo)}</td>
                      <td className="py-1 text-right font-mono">{d.margem_nova ? `${fmt2(d.margem_nova)}%` : '—'}</td>
                      <td className="py-1">{fmtData(d.data_hora)} {d.nome_usuario}</td>
                      <td className="py-1">{fmtData(d.data_envio)} {d.nome_usuario_envio}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
        </div>
      </div>
    </div>
  );
}

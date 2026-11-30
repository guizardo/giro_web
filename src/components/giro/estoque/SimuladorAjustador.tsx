'use client';

// Ajustador de preço do Simulador CBS/IBS 2027: status da linha, envio para o
// Retaguarda (fila de atualização de preço ou troca direta) e histórico.
// Backend: POST /api/giro/simulador-cbs/enviar, GET /api/giro/simulador-cbs/historico
// (MVC_LOGIDOC, tabela GIRO_SIM_PRECO).

import { useEffect, useState } from 'react';
import {
  GiroSimuladorCBSItem, GiroSimAjuste, GiroSimEnvioResponse, GiroSimEnvioResultado,
  GiroSimHistoricoItem, GiroFiliaisResponse, GiroFilial,
} from '@/types/giro';
import { apiFetchClient } from '@/lib/apiFetchClient';
import { qs } from '@/lib/utils';
import { X, Loader2, AlertTriangle, CheckCircle2, History, RefreshCw, Send } from 'lucide-react';

const fmt2 = (v: number) => v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function fmtData(iso: string | null): string {
  if (!iso) return '';
  const [d, h] = iso.split('T');
  const [a, m, dia] = d.split('-');
  return `${dia}/${m}/${a.slice(2)}${h ? ' ' + h.slice(0, 5) : ''}`;
}

// Margem 2027 (%) de um preço qualquer: custo CLD 2027 = coef_fixo + coef_preco × preço
export function margemNoPreco(item: GiroSimuladorCBSItem, preco: number): number | null {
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

export function AjusteStatus({ item, rascunho, onHistorico, onRegravar }: {
  item: GiroSimuladorCBSItem;
  rascunho: GiroSimAjuste | null;
  onHistorico: () => void;
  onRegravar?: () => void;
}) {
  const envio = item.envio ?? null;
  const alterado = !!item.alterado_retaguarda && !!rascunho && rascunho.id === item.rascunho?.id;
  return (
    <div className="flex items-center gap-1 whitespace-nowrap">
      {alterado ? (
        <span className="inline-flex items-center gap-1 rounded border border-red-300 bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold text-red-700"
          title={`O Retaguarda alterou ${item.motivo_alterado || 'o produto'} depois da simulação de ${fmtData(rascunho?.data_hora ?? null)}. Confira o preço novo e grave de novo para poder enviar.`}>
          <AlertTriangle className="h-3 w-3" /> Recalcular
        </span>
      ) : rascunho ? (
        <span className="rounded border border-indigo-300 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700"
          title={`Marcado em ${fmtData(rascunho.data_hora)} · ainda não enviado`}>
          Marcado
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
          {envio.situacao === 'F' ? 'Fila' : 'Trocado'} {fmtData(envio.data_envio).slice(0, 8)}{envio.aplicado ? ' ✓' : ''}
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
  enviado:        ['Enviados', 'text-green-700'],
  pendente:       ['Já pendentes na lista (não enviados)', 'text-amber-700'],
  alterado:       ['Alterados no Retaguarda (recalcular)', 'text-red-700'],
  sem_alteracao:  ['Já estavam no preço novo', 'text-muted-foreground'],
  nao_encontrado: ['Não encontrados', 'text-muted-foreground'],
  erro:           ['Erro', 'text-red-700'],
};

export function EnviarPrecosModal({ filial, marcados, alterados, destino, precosFiliais, nomeProduto, onClose }: {
  filial: string;
  marcados: number;
  alterados: number;
  destino: 'fila' | 'direto';
  precosFiliais: number;      // CONFIG.PRECOS_FILIAIS: 0 = mesmo preço em todas (troca sempre todas)
  nomeProduto: (idDadospro: number) => string | undefined;
  onClose: (enviou: boolean) => void;
}) {
  const porFilial = precosFiliais > 0;
  const [modo, setModo] = useState<'todas' | 'marcadas'>('todas');
  const [filiais, setFiliais] = useState<GiroFilial[]>([]);
  const [marcadas, setMarcadas] = useState<number[]>([Number(filial)]);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [resultado, setResultado] = useState<GiroSimEnvioResponse | null>(null);

  useEffect(() => {
    if (!porFilial) return;
    apiFetchClient<GiroFiliaisResponse>('/api/giro/filiais')
      .then(r => setFiliais((r.filiais ?? []).filter(f => f.codigo > 0)))
      .catch(() => setFiliais([]));
  }, [porFilial]);

  const enviar = async () => {
    setEnviando(true); setErro(null);
    try {
      const resp = await apiFetchClient<GiroSimEnvioResponse>('/api/giro/simulador-cbs/enviar', {
        method: 'POST',
        body: JSON.stringify({
          filial: Number(filial),
          todos: true,
          filiais: porFilial && modo === 'marcadas' ? marcadas : 'todas',
        }),
      });
      if (!resp.ok) throw new Error(resp.erro || 'Falha no envio');
      setResultado(resp);
    } catch (e) {
      setErro(e instanceof Error ? e.message : String(e));
    } finally {
      setEnviando(false);
    }
  };

  const grupos = new Map<GiroSimEnvioResultado['status'], GiroSimEnvioResultado[]>();
  for (const r of resultado?.resultados ?? []) grupos.set(r.status, [...(grupos.get(r.status) ?? []), r]);

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={() => !enviando && onClose(!!resultado)}>
      <div className="bg-white rounded-xl shadow-xl w-full max-w-lg max-h-[85vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-4 py-3 border-b">
          <h2 className="font-semibold">{resultado ? 'Resultado do envio' : 'Enviar preços marcados'}</h2>
          <button onClick={() => onClose(!!resultado)} disabled={enviando}><X className="h-4 w-4" /></button>
        </div>

        <div className="p-4 overflow-auto text-sm space-y-3">
          {!resultado ? (
            <>
              <p>
                <span className="font-semibold">{marcados}</span> produto(s) marcado(s) na filial {filial}.{' '}
                {destino === 'fila'
                  ? 'Os preços vão para a Lista de Atualização de Preço do Retaguarda, onde são conferidos e aplicados.'
                  : 'Os preços serão trocados direto no cadastro do produto (o Retaguarda não usa lista de atualização).'}
              </p>
              {alterados > 0 && (
                <p className="rounded border border-red-200 bg-red-50 px-2 py-1.5 text-xs text-red-800">
                  {alterados} produto(s) foram alterados no Retaguarda depois da simulação e não serão enviados até serem gravados de novo.
                </p>
              )}
              <p className="text-xs text-muted-foreground">
                Produto que já tem preço pendente na lista de atualização (de outra origem, ex.: entrada de nota) não é enviado.
              </p>

              {!porFilial ? (
                <p className="rounded border bg-muted/40 px-2 py-1.5 text-xs">
                  O Retaguarda trabalha com o <b>mesmo preço em todas as filiais</b>: a troca vale para todas.
                </p>
              ) : (
                <div className="rounded border p-2 space-y-2">
                  <p className="text-xs font-semibold">Trocar preço em</p>
                  <label className="flex items-center gap-2 text-xs">
                    <input type="radio" checked={modo === 'todas'} onChange={() => setModo('todas')} /> Todas as filiais
                  </label>
                  <label className="flex items-center gap-2 text-xs">
                    <input type="radio" checked={modo === 'marcadas'} onChange={() => setModo('marcadas')} /> Só as filiais marcadas
                  </label>
                  {modo === 'marcadas' && (
                    <div className="grid grid-cols-2 gap-1 pl-5">
                      {filiais.length === 0 && <span className="text-xs text-muted-foreground">Carregando filiais...</span>}
                      {filiais.map(f => (
                        <label key={f.codigo} className="flex items-center gap-2 text-xs">
                          <input type="checkbox" checked={marcadas.includes(f.codigo)}
                            onChange={e => setMarcadas(m => e.target.checked ? [...m, f.codigo] : m.filter(x => x !== f.codigo))} />
                          {f.codigo} — {(f.fantasia || f.empresa || '').trim()}
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {erro && <p className="text-xs text-red-700">{erro}</p>}
            </>
          ) : (
            <>
              <p className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-green-600" />
                {resultado.enviados ?? 0} produto(s) {resultado.destino === 'direto' ? 'com preço trocado' : 'enviado(s) para a lista de atualização de preço'}.
              </p>
              {Array.from(grupos.entries()).filter(([st]) => st !== 'enviado').map(([st, lista]) => (
                <div key={st}>
                  <p className={`text-xs font-semibold ${STATUS_LABEL[st][1]}`}>{STATUS_LABEL[st][0]} ({lista.length})</p>
                  <ul className="mt-1 space-y-0.5 text-xs">
                    {lista.slice(0, 50).map(r => (
                      <li key={r.id} className="text-muted-foreground">
                        <span className="text-foreground">{(r.id_dadospro && nomeProduto(r.id_dadospro)) || `#${r.id_dadospro ?? r.id}`}</span>: {r.mensagem}
                      </li>
                    ))}
                    {lista.length > 50 && <li className="text-muted-foreground">... e mais {lista.length - 50}</li>}
                  </ul>
                </div>
              ))}
            </>
          )}
        </div>

        <div className="flex justify-end gap-2 px-4 py-3 border-t">
          {!resultado ? (
            <>
              <button onClick={() => onClose(false)} disabled={enviando} className="h-9 px-3 text-sm text-muted-foreground">Cancelar</button>
              <button onClick={enviar} disabled={enviando || marcados === 0 || (porFilial && modo === 'marcadas' && marcadas.length === 0)}
                className="inline-flex items-center gap-2 h-9 px-4 text-sm rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">
                {enviando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                {destino === 'fila' ? 'Enviar para a lista de preço' : 'Trocar preços'}
              </button>
            </>
          ) : (
            <button onClick={() => onClose(true)} className="h-9 px-4 text-sm rounded-md bg-primary text-primary-foreground">Fechar</button>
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

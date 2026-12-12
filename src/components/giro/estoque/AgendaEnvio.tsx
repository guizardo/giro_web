'use client';

// Envio agendado do ajustador de preço (MVC contrato 5, GIRO_SIM_AGENDA).
// O MVC da loja guarda o agendamento e, na hora marcada (hora do servidor da loja),
// envia todos os preços marcados naquele momento, com o usuário que agendou.

import { useCallback, useEffect, useState } from 'react';
import { CalendarClock, CheckCircle2, Loader2, X, AlertTriangle } from 'lucide-react';
import { apiFetchClient } from '@/lib/apiFetchClient';
import { qs } from '@/lib/utils';
import type { GiroSimAgendamento, GiroSimAgendaResponse } from '@/types/giro';

// "2026-12-12T23:00:00" (hora do servidor, sem fuso) -> "12/12 23:00"
export const fmtDataHoraServidor = (s: string | null | undefined, comAno = false) => {
  if (!s) return '—';
  const [d, h] = s.split('T');
  const [a, m, dia] = d.split('-');
  return `${dia}/${m}${comAno ? `/${a}` : ''} ${(h ?? '').slice(0, 5)}`;
};

const SITUACAO: Record<GiroSimAgendamento['situacao'], [string, string]> = {
  P: ['agendado', 'text-indigo-800'],
  X: ['enviando agora', 'text-indigo-800'],
  C: ['concluído', 'text-green-800'],
  E: ['parou com erro', 'text-red-700'],
  A: ['cancelado', 'text-muted-foreground'],
  V: ['não executado', 'text-red-700'],
};

export function useAgendaEnvio(filial: string, ativo: boolean, recarregar: number) {
  const [dados, setDados] = useState<GiroSimAgendaResponse | null>(null);
  const [versao, setVersao] = useState(0);
  const reload = useCallback(() => setVersao(v => v + 1), []);

  useEffect(() => {
    if (!ativo || !filial) { setDados(null); return; }
    let vivo = true;
    apiFetchClient<GiroSimAgendaResponse>(`/api/giro/simulador-cbs/agenda${qs({ filial })}`)
      .then(r => { if (vivo) setDados(r); })
      .catch(() => { if (vivo) setDados(null); });
    return () => { vivo = false; };
  }, [filial, ativo, recarregar, versao]);

  const lista = dados?.agendamentos ?? [];
  const pendente = lista.find(a => a.situacao === 'P' || a.situacao === 'X') ?? null;
  // último que terminou (mostra por 3 dias para a loja ver o resultado na abertura)
  const ultimo = lista.find(a => a.situacao === 'C' || a.situacao === 'E' || a.situacao === 'V') ?? null;
  return { dados, pendente, ultimo, reload };
}

// Chip da barra do ajustador: agendamento pendente (com cancelar) ou o resultado do último
export function AgendaEnvioChip({ pendente, ultimo, agora, podeEditar, onMudou, nomeProduto }: {
  pendente: GiroSimAgendamento | null;
  ultimo: GiroSimAgendamento | null;
  agora?: string;
  podeEditar: boolean;
  onMudou: () => void;
  nomeProduto: (idDadospro: number) => string | undefined;
}) {
  const [cancelando, setCancelando] = useState(false);
  const [detalhe, setDetalhe] = useState<GiroSimAgendamento | null>(null);

  const cancelar = async () => {
    if (!pendente || !window.confirm(`Cancelar o envio agendado para ${fmtDataHoraServidor(pendente.data_hora, true)}? Os preços continuam marcados.`)) return;
    setCancelando(true);
    try {
      const r = await apiFetchClient<GiroSimAgendaResponse>('/api/giro/simulador-cbs/agenda/cancelar', {
        method: 'POST', body: JSON.stringify({ id: pendente.id }),
      });
      if (!r.ok) window.alert(r.erro || 'Não foi possível cancelar');
    } finally {
      setCancelando(false);
      onMudou();
    }
  };

  const recente = ultimo && ultimo.data_fim && agora
    && (new Date(agora).getTime() - new Date(ultimo.data_fim).getTime()) < 3 * 24 * 3600 * 1000;

  if (pendente) {
    return (
      <span className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-indigo-300 bg-white text-xs text-indigo-900"
        title={`Agendado por ${pendente.nome_usuario || pendente.usuario}. Na hora (do servidor da loja) envia todos os preços marcados nesse momento.`}>
        {pendente.situacao === 'X' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CalendarClock className="h-3.5 w-3.5" />}
        {pendente.situacao === 'X' ? 'Enviando o agendado...' : <>Envio agendado: <b>{fmtDataHoraServidor(pendente.data_hora)}</b></>}
        {pendente.situacao === 'P' && podeEditar && (
          <button onClick={cancelar} disabled={cancelando} className="ml-1 text-red-700 hover:underline disabled:opacity-50">
            {cancelando ? 'cancelando...' : 'cancelar'}
          </button>
        )}
      </span>
    );
  }
  if (!ultimo || !recente) return null;
  const [rot, cor] = SITUACAO[ultimo.situacao];
  return (
    <>
      <button onClick={() => setDetalhe(ultimo)} title={ultimo.mensagem}
        className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border bg-white text-xs hover:bg-muted ${cor}`}>
        {ultimo.situacao === 'C' ? <CheckCircle2 className="h-3.5 w-3.5" /> : <AlertTriangle className="h-3.5 w-3.5" />}
        Agendado {fmtDataHoraServidor(ultimo.data_hora)}: {rot}
        {ultimo.situacao !== 'V' && <> · {ultimo.enviados} enviado(s){ultimo.nao_enviados > 0 && `, ${ultimo.nao_enviados} não`}</>}
      </button>
      {detalhe && <AgendaDetalheModal ag={detalhe} nomeProduto={nomeProduto} onClose={() => setDetalhe(null)} />}
    </>
  );
}

function AgendaDetalheModal({ ag, nomeProduto, onClose }: {
  ag: GiroSimAgendamento;
  nomeProduto: (idDadospro: number) => string | undefined;
  onClose: () => void;
}) {
  const [rot, cor] = SITUACAO[ag.situacao];
  const nao = ag.resultado?.nao_enviados ?? [];
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-xl w-full max-w-lg max-h-[85vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-4 py-3 border-b">
          <h2 className="font-semibold">Envio agendado de {fmtDataHoraServidor(ag.data_hora, true)}</h2>
          <button onClick={onClose}><X className="h-4 w-4" /></button>
        </div>
        <div className="p-4 overflow-auto text-sm space-y-3">
          <p className={`font-semibold ${cor}`}>{rot[0].toUpperCase() + rot.slice(1)}</p>
          <p>{ag.mensagem}</p>
          <p className="text-xs text-muted-foreground">
            Agendado por {ag.nome_usuario || ag.usuario}
            {ag.data_inicio && <> · começou {fmtDataHoraServidor(ag.data_inicio)}</>}
            {ag.data_fim && <> · terminou {fmtDataHoraServidor(ag.data_fim)}</>}
            {ag.destino === 'direto' ? ' · troca direta no cadastro' : ' · lista de atualização'}
          </p>
          {ag.destino === 'direto' && ag.enviados > 0 && (
            <p className="rounded border border-amber-200 bg-amber-50 px-2 py-1.5 text-xs text-amber-900">
              Os preços foram trocados direto no cadastro: confira as etiquetas da gôndola antes de abrir a loja.
            </p>
          )}
          {nao.length > 0 && (
            <div>
              <p className="text-xs font-semibold">Não enviados ({ag.nao_enviados}) — continuam marcados no simulador:</p>
              <ul className="mt-1 space-y-0.5 text-xs">
                {nao.slice(0, 100).map(r => (
                  <li key={`${r.id}-${r.filial}`} className="text-muted-foreground">
                    <span className="text-foreground">{nomeProduto(r.id_dadospro) || `#${r.id_dadospro || r.id}`}</span>
                    {r.filial ? ` (loja ${r.filial})` : ''}: {r.mensagem}
                  </li>
                ))}
                {ag.nao_enviados > nao.slice(0, 100).length && <li className="text-muted-foreground">... e mais {ag.nao_enviados - nao.slice(0, 100).length}</li>}
              </ul>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// Painel "Agendar" dentro da janela de envio
export function AgendarPainel({ agora, toleranciaH, valor, onChange, destino, todasLojas, forcar, onForcar }: {
  agora: string | undefined;
  toleranciaH: number;
  valor: { data: string; hora: string };
  onChange: (v: { data: string; hora: string }) => void;
  destino: 'fila' | 'direto';
  todasLojas: boolean;
  forcar: boolean;
  onForcar: (v: boolean) => void;
}) {
  const local = new Date();
  const servidor = agora ? new Date(agora) : null;
  const difMin = servidor ? Math.round((servidor.getTime() - local.getTime()) / 60000) : 0;
  return (
    <div className="rounded border border-indigo-200 bg-indigo-50/50 px-3 py-2 space-y-2 text-xs">
      <div className="flex items-center gap-2">
        <span>Enviar em</span>
        <input type="date" value={valor.data} onChange={e => onChange({ ...valor, data: e.target.value })}
          className="h-7 rounded border px-1.5 bg-white" />
        <span>às</span>
        <input type="time" value={valor.hora} onChange={e => onChange({ ...valor, hora: e.target.value })}
          className="h-7 rounded border px-1.5 bg-white" />
      </div>
      <p className="text-muted-foreground">
        Hora do servidor da loja{servidor ? `: agora ${fmtDataHoraServidor(agora, true)}` : ''}.
        {Math.abs(difMin) >= 5 && <b className="text-amber-800"> O relógio do servidor está {Math.abs(difMin)} min {difMin > 0 ? 'adiantado' : 'atrasado'} em relação a este computador.</b>}
      </p>
      <p className="text-muted-foreground">
        Na hora marcada a API da loja envia <b>todos os preços marcados naquele momento</b>, com o seu usuário, mesmo com esta tela fechada.
        Se o servidor estiver desligado e só voltar mais de {toleranciaH} h depois do horário, o envio não roda (para não trocar preço com a loja aberta).
      </p>
      {destino === 'direto' && todasLojas && (
        <label className="flex items-start gap-1.5">
          <input type="checkbox" checked={forcar} onChange={e => onForcar(e.target.checked)} className="mt-0.5" />
          <span>Igualar o preço nas lojas que hoje estão com preço diferente (sem isso, esses produtos ficam marcados para você confirmar).</span>
        </label>
      )}
    </div>
  );
}

// Sugestão inicial: hoje às 22:00 (hora do servidor), ou amanhã se já passou
export function agendaPadrao(agora: string | undefined): { data: string; hora: string } {
  const base = agora ? new Date(agora) : new Date();
  const alvo = new Date(base);
  alvo.setHours(22, 0, 0, 0);
  if (alvo.getTime() - base.getTime() < 10 * 60000) alvo.setDate(alvo.getDate() + 1);
  const p = (n: number) => String(n).padStart(2, '0');
  return { data: `${alvo.getFullYear()}-${p(alvo.getMonth() + 1)}-${p(alvo.getDate())}`, hora: '22:00' };
}

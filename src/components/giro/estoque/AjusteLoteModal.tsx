'use client';

import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCheck, Loader2, Send, X } from 'lucide-react';

// Ajuste em lote dos produtos que perderam benefício: a tela carrega TODOS os produtos
// da filial com benefício perdido (não só os da página), monta os candidatos e esta
// janela mostra o resumo, aplica o teto de variação, marca o preço sugerido como preço
// novo e, no fim, pergunta se envia para o Retaguarda (o envio é o mesmo do botão
// "Enviar marcados", com a conferência de destino e alterados).

export interface CandidatoLote<T> {
  ref:      T;          // linha da tela (devolvida em onMarcar)
  produto:  string;
  filial:   number;
  preco:    number;     // atual
  sugerido: number;
  varPerc:  number;     // sugerido sobre o atual
  venda30:  number;
  impacto:  number;     // impacto mensal no lucro se nada for feito (negativo = perde)
}

export interface PuladosLote {
  semSugestao: number;  // sem preço, sem sugerido ou sugerido igual ao atual
  jaMarcado:   number;  // já tem preço novo marcado (não sobrescreve o que o usuário fez)
  pendente:    number;  // enviado para a lista de atualização e ainda não aplicado
  alterado:    number;  // alterado no Retaguarda depois da marcação
}

const fmt2 = (v: number) => v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const toNum = (s: string) => { const n = Number(s.replace(/\./g, '').replace(',', '.')); return Number.isFinite(n) ? n : NaN; };

export function AjusteLoteModal<T>({ filial, todasLojas, destino, carregar, onMarcar, onFechar }: {
  filial:     string;
  todasLojas: boolean;
  destino:    'fila' | 'direto';
  carregar:   () => Promise<{ candidatos: CandidatoLote<T>[]; pulados: PuladosLote; produtos: number }>;
  onMarcar:   (lista: CandidatoLote<T>[]) => Promise<boolean>;
  onFechar:   (acao: 'nada' | 'marcou' | 'enviar') => void;
}) {
  const [etapa, setEtapa] = useState<'carregando' | 'resumo' | 'marcando' | 'marcado' | 'erro'>('carregando');
  const [erro, setErro] = useState('');
  const [dados, setDados] = useState<{ candidatos: CandidatoLote<T>[]; pulados: PuladosLote; produtos: number } | null>(null);
  const [teto, setTeto] = useState('');
  const [marcados, setMarcados] = useState(0);

  // carrega uma vez ao abrir (marcar muda as marcações da tela e recriaria "carregar")
  useEffect(() => {
    let vivo = true;
    carregar()
      .then(d => { if (vivo) { setDados(d); setEtapa('resumo'); } })
      .catch(e => { if (vivo) { setErro(e instanceof Error ? e.message : String(e)); setEtapa('erro'); } });
    return () => { vivo = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const tetoNum = teto.trim() === '' ? null : toNum(teto);
  const tetoInvalido = tetoNum != null && (Number.isNaN(tetoNum) || tetoNum <= 0);

  const { alvo, acimaTeto, reajusteMedio, lucroRecuperado } = useMemo(() => {
    const cands = dados?.candidatos ?? [];
    const lim = tetoNum != null && !tetoInvalido ? tetoNum : null;
    const alvo = lim == null ? cands : cands.filter(c => c.varPerc <= lim + 1e-9);
    let somaPreco = 0, somaSug = 0, perda = 0;
    for (const c of alvo) {
      somaPreco += c.preco * c.venda30;
      somaSug   += c.sugerido * c.venda30;
      if (c.impacto < 0) perda -= c.impacto;
    }
    return {
      alvo, acimaTeto: cands.length - alvo.length,
      reajusteMedio: somaPreco > 0 ? (somaSug / somaPreco - 1) * 100 : null,
      lucroRecuperado: perda,
    };
  }, [dados, tetoNum, tetoInvalido]);

  const marcar = async () => {
    setEtapa('marcando');
    const ok = await onMarcar(alvo);
    setMarcados(alvo.length);
    setEtapa(ok ? 'marcado' : 'erro');
    if (!ok) setErro('Nem todos os preços foram marcados. Veja a mensagem na tela do simulador.');
  };

  const ocupado = etapa === 'carregando' || etapa === 'marcando';
  const fechar = () => { if (!ocupado) onFechar(etapa === 'marcado' || (etapa === 'erro' && marcados > 0) ? 'marcou' : 'nada'); };
  const p = dados?.pulados;
  const nPulados = p ? p.semSugestao + p.jaMarcado + p.pendente + p.alterado + acimaTeto : 0;

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={fechar}>
      <div className="bg-white rounded-xl shadow-xl w-full max-w-lg max-h-[85vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-4 py-3 border-b">
          <h2 className="font-semibold">
            {etapa === 'marcado' ? 'Preços marcados' : 'Ajustar todos que perderam benefício'}
          </h2>
          <button onClick={fechar} disabled={ocupado}><X className="h-4 w-4" /></button>
        </div>

        <div className="p-4 overflow-auto text-sm space-y-3">
          {etapa === 'carregando' && (
            <p className="flex items-center gap-2 text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Calculando todos os produtos da loja {filial} que perderam benefício...
            </p>
          )}

          {etapa === 'erro' && (
            <p className="flex items-start gap-1.5 rounded border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800">
              <AlertTriangle className="h-4 w-4 shrink-0" /> {erro}
            </p>
          )}

          {(etapa === 'resumo' || etapa === 'marcando') && dados && (
            <>
              <p>
                O preço sugerido (que mantém a margem de hoje, ou a margem-alvo da tela) vira o preço novo de{' '}
                <span className="font-semibold">{alvo.length}</span> {todasLojas ? `produto(s) da loja ${filial} (preço igual em todas as lojas)` : 'linha(s) de loja'}{' '}
                entre os {dados.produtos} que perderam benefício. Os outros filtros da tela não valem aqui.
              </p>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="rounded border px-2 py-1.5">
                  <p className="text-muted-foreground">Reajuste médio (pond. venda)</p>
                  <p className="font-mono font-semibold">{reajusteMedio != null ? `${reajusteMedio > 0 ? '+' : ''}${fmt2(reajusteMedio)}%` : '—'}</p>
                </div>
                <div className="rounded border px-2 py-1.5">
                  <p className="text-muted-foreground">Lucro mensal que deixa de perder</p>
                  <p className="font-mono font-semibold text-green-700">R$ {fmt2(lucroRecuperado)}</p>
                </div>
              </div>
              <label className="flex items-center gap-2 text-xs">
                <span>Não aumentar mais de</span>
                <input value={teto} onChange={e => setTeto(e.target.value)} placeholder="sem teto" inputMode="decimal"
                  className={`h-7 w-20 rounded border px-2 text-right font-mono ${tetoInvalido ? 'border-red-400' : ''}`} />
                <span>% (vazio = sem teto)</span>
              </label>
              {nPulados > 0 && p && (
                <div className="rounded border border-amber-200 bg-amber-50 px-2 py-1.5 text-xs text-amber-900 space-y-0.5">
                  <p className="font-semibold">Ficam de fora ({nPulados}):</p>
                  {p.jaMarcado > 0 && <p>· {p.jaMarcado} já têm preço novo marcado (o lote não sobrescreve)</p>}
                  {p.pendente > 0 && <p>· {p.pendente} já enviados e ainda pendentes na lista de atualização</p>}
                  {p.alterado > 0 && <p>· {p.alterado} alterados no Retaguarda depois da marcação</p>}
                  {p.semSugestao > 0 && <p>· {p.semSugestao} sem preço sugerido diferente do atual</p>}
                  {acimaTeto > 0 && <p>· {acimaTeto} com aumento acima do teto</p>}
                </div>
              )}
              <p className="text-xs text-muted-foreground">Nada é enviado ao Retaguarda nesta etapa: os preços ficam marcados e dá para revisar ou desmarcar.</p>
            </>
          )}

          {etapa === 'marcado' && (
            <>
              <p className="flex items-center gap-1.5 text-green-800">
                <CheckCheck className="h-4 w-4" /> {marcados} preço(s) novo(s) marcado(s).
              </p>
              <p className="font-semibold">Enviar agora para o Retaguarda?</p>
              <p className="text-xs text-muted-foreground">
                {destino === 'fila'
                  ? 'Os preços vão para a Lista de Atualização de Preço do Retaguarda, onde são conferidos e aplicados (com etiquetas).'
                  : 'Os preços são trocados direto no cadastro do produto, na hora. Faça com a loja fechada e troque as etiquetas da gôndola.'}
              </p>
            </>
          )}
        </div>

        <div className="flex justify-end gap-2 px-4 py-3 border-t">
          {(etapa === 'resumo' || etapa === 'marcando') && (
            <>
              <button onClick={fechar} disabled={ocupado} className="h-8 px-3 rounded-md text-muted-foreground hover:text-foreground disabled:opacity-50">Cancelar</button>
              <button onClick={marcar} disabled={ocupado || tetoInvalido || alvo.length === 0}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50">
                {etapa === 'marcando' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCheck className="h-3.5 w-3.5" />}
                Marcar {alvo.length} preço(s)
              </button>
            </>
          )}
          {etapa === 'marcado' && (
            <>
              <button onClick={() => onFechar('marcou')} className="h-8 px-3 rounded-md border hover:bg-muted">Deixar marcado para revisar</button>
              <button onClick={() => onFechar('enviar')}
                className="inline-flex items-center gap-1.5 h-8 px-3 rounded-md bg-indigo-600 text-white hover:bg-indigo-700">
                <Send className="h-3.5 w-3.5" /> Enviar agora
              </button>
            </>
          )}
          {(etapa === 'erro' || etapa === 'carregando') && (
            <button onClick={fechar} disabled={ocupado} className="h-8 px-3 rounded-md border hover:bg-muted disabled:opacity-50">Fechar</button>
          )}
        </div>
      </div>
    </div>
  );
}

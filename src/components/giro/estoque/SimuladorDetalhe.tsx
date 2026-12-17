'use client';

// Linha de detalhe do Simulador CBS/IBS 2027: aberta ao clicar no preço de uma loja,
// mostra logo abaixo do produto tudo o que entra no cálculo (CLD de hoje, CBS/IBS
// 2027, coeficientes do preço sugerido) da loja escolhida. Outra loja = o mesmo
// produto recalculado pelo /api/giro/simulador-cbs daquela filial.

import { useEffect, useState } from 'react';
import { GiroSimuladorCBSItem, GiroSimAjuste } from '@/types/giro';
import { apiFetchClient } from '@/lib/apiFetchClient';
import { Loader2, X } from 'lucide-react';
import { CLDDetalhe, ParamRTC } from './GiroProdutoCLDModal';
import { margemNoPreco } from './SimuladorAjustador';

const fmt2 = (v: number) => v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmt4 = (v: number) => v.toLocaleString('pt-BR', { minimumFractionDigits: 4, maximumFractionDigits: 4 });

export interface LojaPreco { filial: number; preco: number }

export function SimuladorDetalheLinha({ item, filialAtual, filialSel, lojas, rascunho, simPath, credSimples, credIcmsPres, paramRtc, onTrocarLoja, onFechar }: {
  item:         GiroSimuladorCBSItem;          // linha da loja da tela
  filialAtual:  number;
  filialSel:    number;                        // loja cujo cálculo está aberto
  lojas:        LojaPreco[];                   // lojas com o produto (vazio = só a da tela)
  rascunho:     GiroSimAjuste | null;          // preço marcado na loja da tela
  simPath:      (filial: number, busca: string) => string;
  credSimples?: string;                        // % de crédito de fornecedor do Simples
  credIcmsPres?: { p000: string; p020: string }; // crédito de ICMS presumido sem NF (parâmetro ligado)
  paramRtc?:    ParamRTC;                      // alíquotas/cenário da simulação
  onTrocarLoja: (filial: number) => void;
  onFechar:     () => void;
}) {
  const outraLoja = filialSel !== filialAtual;
  const [simOutra, setSimOutra] = useState<GiroSimuladorCBSItem | null>(null);
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    if (!outraLoja) return;
    let vivo = true;
    setSimOutra(null); setErro(null); setCarregando(true);
    // busca pelo código (ou nome) e acha o mesmo cadastro (FK_ID_PRO) na outra loja
    apiFetchClient<{ dados?: GiroSimuladorCBSItem[]; ERRO?: string }>(simPath(filialSel, item.cod_pro || item.produto))
      .then(r => {
        if (!vivo) return;
        if (r.ERRO) { setErro(r.ERRO); return; }
        const achado = (r.dados ?? []).find(d => d.fk_id_pro === item.fk_id_pro && d.fk_cod_filial === item.fk_cod_filial);
        if (achado) setSimOutra(achado);
        else setErro(`Produto não encontrado no simulador da loja ${filialSel} (sem giro calculado nessa loja).`);
      })
      .catch(e => { if (vivo) setErro(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (vivo) setCarregando(false); });
    return () => { vivo = false; };
  }, [outraLoja, filialSel, item, simPath]);

  const sim = outraLoja ? simOutra : item;
  const precoNovo = !outraLoja ? rascunho?.preco_novo ?? null : null;
  const margemNova = sim && precoNovo != null ? margemNoPreco(sim, precoNovo) : null;
  const lojasTab = lojas.length > 0 ? lojas : [{ filial: filialAtual, preco: item.preco }];

  return (
    <div className="space-y-2 border-l-4 border-indigo-400 bg-indigo-50/30 px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold text-indigo-900">Cálculo da loja</span>
        <span className="inline-flex flex-wrap gap-1">
          {lojasTab.map(l => (
            <button key={l.filial} onClick={() => onTrocarLoja(l.filial)}
              className={`rounded border px-1.5 py-0.5 font-mono text-[11px] ${l.filial === filialSel
                ? 'border-indigo-600 bg-indigo-600 text-white'
                : 'border-indigo-200 bg-white text-indigo-900 hover:bg-indigo-100'}`}>
              L{l.filial} {fmt2(l.preco)}
            </button>
          ))}
        </span>
        {sim?.coef_fixo != null && sim.coef_preco != null && (
          <span className="text-[11px] text-muted-foreground"
            title="Custo CLD 2027 = parte fixa (custo − créditos) + coeficiente × preço (custo fixo %, comissão %, ICMS e CBS/IBS sobre o preço). Preço sugerido = parte fixa ÷ (1 − margem − coeficiente).">
            Custo CLD 2027 = <span className="font-mono text-foreground">{fmt2(sim.coef_fixo)} + {fmt4(sim.coef_preco)} × preço</span>
            {sim.preco_sugerido != null && <> · sugerido <span className="font-mono font-semibold text-foreground">{fmt2(sim.preco_sugerido)}</span></>}
            {precoNovo != null && (
              <> · preço novo <span className="font-mono font-semibold text-indigo-800">{fmt2(precoNovo)}</span>
                {margemNova != null && <> (margem {fmt2(margemNova)}%)</>}</>
            )}
          </span>
        )}
        <button onClick={onFechar} title="Fechar" className="ml-auto h-6 w-6 inline-flex items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {carregando && (
        <div className="flex items-center gap-2 py-3 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" /> Calculando a loja {filialSel}...
        </div>
      )}
      {erro && <p className="py-2 text-xs text-red-700">{erro}</p>}
      {sim && (
        <CLDDetalhe key={`${sim.id_dadospro}-${sim.cod_filial}`} idDadospro={sim.id_dadospro} codFilial={sim.cod_filial}
          simulacao={sim} precoNovo={precoNovo} credSimples={credSimples} credIcmsPres={credIcmsPres} paramRtc={paramRtc} layout="linha" />
      )}
    </div>
  );
}

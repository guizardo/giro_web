'use client';

import { AlertTriangle } from 'lucide-react';
import { CONTRATO_MINIMO, GiroApiSimulador, statusApiSimulador } from '@/lib/apiSimulador';

// Faixa de aviso quando o MVC da loja está abaixo do contrato que esta tela exige.
// Com o MVC desatualizado a tela continua funcionando, mas sem os recursos listados.
// carregado=false: resposta ainda não chegou (não avisa antes da hora).
export function AvisoApiSimulador({ api, carregado }: { api: GiroApiSimulador | null | undefined; carregado: boolean }) {
  if (!carregado) return null;
  const st = statusApiSimulador(api);
  if (st.ok) return null;
  return (
    <div className="shrink-0 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 flex items-start gap-2">
      <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
      <div className="space-y-0.5">
        <p className="font-semibold">
          O MVC desta loja está desatualizado para o Simulador Preço
          {st.versaoExe ? ` (versão ${st.versaoExe}, contrato ${st.contrato})` : ' (versão anterior ao controle de contrato)'}
          {` — esta tela precisa do contrato ${CONTRATO_MINIMO}.`}
        </p>
        {st.faltando.length > 0 && <p>Sem a atualização, a tela não tem: {st.faltando.join('; ')}.</p>}
        <p>Atualize o MVC pelo Versões. Os valores mostrados seguem o cálculo da versão instalada.</p>
      </div>
    </div>
  );
}

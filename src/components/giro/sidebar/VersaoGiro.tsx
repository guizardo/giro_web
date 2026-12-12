'use client';

import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';

// Versão desta aba (fixada no build). Uma aba aberta antes do deploy continua com
// o código antigo até recarregar; por isso consulta /api/versao ao voltar para a
// aba e a cada 10 min, e avisa quando o servidor já está em outra versão.
const VERSAO = process.env.NEXT_PUBLIC_GIRO_VERSAO ?? '';
const COMMIT = process.env.NEXT_PUBLIC_GIRO_COMMIT ?? '';

export default function VersaoGiro() {
  const [nova, setNova] = useState<string | null>(null);

  useEffect(() => {
    if (!VERSAO) return;
    let vivo = true;
    const checar = () => {
      if (document.visibilityState !== 'visible') return;
      fetch('/api/versao', { cache: 'no-store' })
        .then(r => (r.ok ? r.json() : null))
        .then((j: { versao?: string } | null) => {
          if (vivo && j?.versao && j.versao !== VERSAO) setNova(j.versao);
        })
        .catch(() => { /* offline: tenta depois */ });
    };
    checar();
    const t = setInterval(checar, 10 * 60 * 1000);
    document.addEventListener('visibilitychange', checar);
    return () => { vivo = false; clearInterval(t); document.removeEventListener('visibilitychange', checar); };
  }, []);

  return (
    <div className="space-y-1">
      <p className="text-[11px] text-muted-foreground font-mono" title={`Versão do Giro 360° (build ${VERSAO}${COMMIT ? `, commit ${COMMIT}` : ''})`}>
        v{VERSAO || 'dev'}{COMMIT ? ` · ${COMMIT}` : ''}
      </p>
      {nova && (
        <button onClick={() => window.location.reload()}
          title={`O servidor já está na versão ${nova}. Esta aba ainda usa a ${VERSAO}.`}
          className="w-full inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-100">
          <RefreshCw className="h-3 w-3" /> Nova versão: recarregar
        </button>
      )}
    </div>
  );
}

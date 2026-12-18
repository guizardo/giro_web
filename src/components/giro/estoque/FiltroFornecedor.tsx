'use client';

import { useEffect, useState } from 'react';
import { Building2, X } from 'lucide-react';
import { qs } from '@/lib/utils';
import { useGiroFetch } from '@/hooks/useGiroFetch';
import type { GiroFornecedoresResponse } from '@/types/giro';

export interface FornecedorFiltro {
  id:   string;   // "COD_FOR-FOR_FILIAL" (SRQFOR), o mesmo formato do MVC
  nome: string;
}

// Filtro compacto de fornecedor para barras de filtro: busca com debounce em
// /api/giro/fornecedores e mostra o escolhido como etiqueta com X.
export function FiltroFornecedor({ valor, onChange, disabled }: {
  valor:     FornecedorFiltro | null;
  onChange:  (f: FornecedorFiltro | null) => void;
  disabled?: boolean;
}) {
  const [termo, setTermo]         = useState('');
  const [debounced, setDebounced] = useState('');
  const [open, setOpen]           = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(termo.trim()), 300);
    return () => clearTimeout(t);
  }, [termo]);

  const path = open && debounced.length >= 2 ? `/api/giro/fornecedores${qs({ busca: debounced, limit: 20 })}` : '';
  const { data, loading } = useGiroFetch<GiroFornecedoresResponse>(path);
  const resultados = data?.fornecedores ?? [];

  if (valor) {
    return (
      <span className="inline-flex items-center gap-1.5 h-8 max-w-56 rounded-md border border-indigo-300 bg-indigo-50 px-2 text-xs text-indigo-800" title={`Fornecedor: ${valor.nome}`}>
        <Building2 className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate">{valor.nome}</span>
        <button type="button" onClick={() => onChange(null)} disabled={disabled} className="shrink-0 hover:text-indigo-950" title="Limpar fornecedor">
          <X className="h-3.5 w-3.5" />
        </button>
      </span>
    );
  }

  return (
    <div className="relative">
      <div className="flex items-center gap-1.5 h-8 w-48 rounded-md border border-input px-2">
        <Building2 className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
        <input
          value={termo}
          disabled={disabled}
          onChange={(e) => { setTermo(e.target.value); setOpen(true); }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          placeholder="Fornecedor"
          className="flex-1 min-w-0 outline-none text-sm bg-transparent placeholder:text-muted-foreground"
        />
      </div>
      {open && debounced.length >= 2 && (
        <div className="absolute z-30 mt-1 w-80 rounded-md border bg-white shadow-lg max-h-72 overflow-auto">
          {loading ? (
            <p className="text-xs text-muted-foreground p-2">Buscando...</p>
          ) : resultados.length === 0 ? (
            <p className="text-xs text-muted-foreground p-2">Nenhum fornecedor encontrado</p>
          ) : resultados.map((f) => (
            <button
              key={`${f.cod_for}-${f.for_filial}`}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onChange({ id: `${f.cod_for}-${f.for_filial}`, nome: f.fantas_for || f.nome_for || `Fornecedor ${f.cod_for}` });
                setOpen(false); setTermo('');
              }}
              className="w-full px-2.5 py-1.5 text-left hover:bg-muted/60 border-b last:border-0"
            >
              <p className="text-xs font-medium truncate">{f.fantas_for || f.nome_for}</p>
              {f.fantas_for && f.nome_for && f.fantas_for !== f.nome_for && (
                <p className="text-[10px] text-muted-foreground truncate">{f.nome_for}</p>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

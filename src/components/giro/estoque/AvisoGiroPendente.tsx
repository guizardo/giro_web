'use client';

import { useEffect, useState } from 'react';
import { Info, RefreshCw } from 'lucide-react';
import { apiFetchClient } from '@/lib/apiFetchClient';
import type { GiroOverview } from '@/types/giro';

// Primeiro uso: o Simulador lê a venda e a curva de CONS_GIRO_ATUAL, que só existe
// depois que o serviço MonitorGiro faz a primeira carga.
//   vazio      = tabela criada, loja ainda sem nenhum produto processado
//   sem_tabela = banco ainda sem as tabelas do giro
export type GiroPendente = 'vazio' | 'sem_tabela';

// Situação do giro da loja. null = já processado, ainda consultando ou não deu para
// saber (nesse caso não avisa). Usa /overview, que qualquer versão do MVC atende.
export function useGiroPendente(filial: string, refresh: number): GiroPendente | null {
  // guarda a filial junto: ao trocar de loja o aviso da anterior some, e ao verificar
  // de novo a mesma loja ele fica na tela até a resposta chegar
  const [estado, setEstado] = useState<{ filial: string; pendente: GiroPendente | null } | null>(null);
  useEffect(() => {
    let vivo = true;
    const setPendente = (pendente: GiroPendente | null) => setEstado({ filial, pendente });
    if (filial === '0') return;
    apiFetchClient<Partial<GiroOverview> & { ERRO?: string }>(`/api/giro/overview?filial=${filial}`)
      .then(r => {
        if (!vivo) return;
        // O MVC devolve erro de banco com HTTP 200 e o texto em ERRO
        if (r.ERRO) setPendente(/table unknown[\s\S]*CONS_GIRO_ATUAL/i.test(r.ERRO) ? 'sem_tabela' : null);
        else setPendente(r.total_produtos === 0 ? 'vazio' : null);
      })
      .catch(() => { /* sem resposta: a própria lista mostra o erro */ });
    return () => { vivo = false; };
  }, [filial, refresh]);
  return estado?.filial === filial ? estado.pendente : null;
}

// peloCadastro: loja com a tag Simulador pelo cadastro lista os produtos mesmo sem giro
export function AvisoGiroPendente({ pendente, filial, peloCadastro, verificando, onVerificar }: {
  pendente:     GiroPendente;
  filial:       string;
  peloCadastro: boolean;
  verificando:  boolean;
  onVerificar:  () => void;
}) {
  const listaProdutos = peloCadastro && pendente === 'vazio';
  return (
    <div role="status" className="shrink-0 rounded-lg border border-blue-300 bg-blue-50 px-3 py-2.5 text-sm text-blue-950 flex items-start gap-2.5">
      <Info className="h-5 w-5 shrink-0 mt-0.5 text-blue-600" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="font-semibold">
          {pendente === 'sem_tabela'
            ? 'O giro de estoque ainda não foi instalado neste banco'
            : `O giro de estoque da filial ${filial} ainda não foi processado`}
        </p>
        <p>
          {listaProdutos
            ? 'Os produtos abaixo vêm do cadastro, e o preço sugerido já pode ser usado. A venda de 30 dias, a curva e o impacto mensal ficam zerados até o primeiro processamento.'
            : 'O simulador usa as vendas da loja para listar os produtos e calcular o impacto. Por isso a lista está vazia: não é erro no cadastro nem nos filtros.'}
        </p>
        <p>
          {pendente === 'sem_tabela'
            ? 'Fale com o suporte para instalar o giro no banco e iniciar o serviço MonitorGiro no servidor.'
            : 'No primeiro uso, o serviço MonitorGiro lê os últimos 12 meses de movimento, o que pode demorar conforme o tamanho da loja. Depois ele atualiza todas as noites. Se o aviso continuar no dia seguinte, peça ao suporte para conferir se o serviço está iniciado no servidor.'}
        </p>
      </div>
      <button onClick={onVerificar} disabled={verificando}
        className="shrink-0 inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border border-blue-300 bg-white text-xs font-medium text-blue-800 hover:bg-blue-100 disabled:opacity-50">
        <RefreshCw className={`h-3.5 w-3.5 ${verificando ? 'animate-spin' : ''}`} />
        Verificar de novo
      </button>
    </div>
  );
}

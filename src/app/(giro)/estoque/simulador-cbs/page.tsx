import { cookies } from 'next/headers';
import GiroSimuladorCBSView from '@/components/giro/estoque/GiroSimuladorCBSView';
import SimuladorReformaBloqueado from '@/components/giro/SimuladorReformaBloqueado';
import { simuladorCadastroAtivo, simuladorReformaLiberado } from '@/lib/empresaFlags';

// Shell estático — lê só o cookie de filial (sem chamada ao backend).
// Dados buscados client-side pela View via useGiroInfiniteList (browser → backend direto).
// Liberado por empresa no portal admin (Simulador Reforma): a mesma liberação vale
// para o ajustador de preço (marcar e enviar o preço novo ao Retaguarda).
export default function SimuladorCBSPage() {
  if (!simuladorReformaLiberado()) return <SimuladorReformaBloqueado />;
  const filialAtual = cookies().get('giro_filial')?.value ?? '1';
  // Tag Simulador pelo cadastro: crédito de ICMS presumido (sem NF) já vem marcado
  return <GiroSimuladorCBSView filialAtual={filialAtual} credPresumidoPadrao={simuladorCadastroAtivo()} />;
}

// Célula "Última compra" (Parados / Ruptura): data + há quantos dias.
// Cor sinaliza compra antiga: > 90 dias laranja, > 180 dias vermelho.

export function formatUltimaCompra(data: string | null): string {
  if (!data) return '';
  const [a, m, d] = data.split('-');
  return `${d}/${m}/${a.slice(2)}`;
}

export default function UltimaCompraCell({ data, dias }: { data: string | null; dias: number | null }) {
  if (!data || dias == null) return <span className="text-muted-foreground">—</span>;
  const color =
    dias > 180 ? 'text-red-600' :
    dias > 90  ? 'text-orange-500' : 'text-muted-foreground';
  return (
    <span className="font-mono text-xs whitespace-nowrap" title={`Última compra há ${dias} dia(s)`}>
      {formatUltimaCompra(data)} <span className={color}>({dias}d)</span>
    </span>
  );
}

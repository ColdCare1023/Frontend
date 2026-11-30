/**
 * HU-50 esc. 3: validación en el cliente de la IP de origen que filtra la
 * bitácora. Replica lo que acepta el backend (`IPv4Address | IPv6Address` en
 * auditoria_router.py): una dirección sin máscara ni zona. El backend la
 * vuelve a validar (422) y la compara en su forma canónica.
 */
const OCTETO = '(25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)'
const IPV4 = new RegExp(`^${OCTETO}(\\.${OCTETO}){3}$`)

function esIpv6(valor: string): boolean {
  if (!valor.includes(':') || !/^[0-9a-fA-F:.]+$/.test(valor)) return false
  try {
    // El analizador de URL del navegador valida la sintaxis IPv6 completa
    // (grupos, «::» único, IPv4 embebida al final).
    new URL(`http://[${valor}]/`)
    return true
  } catch {
    return false
  }
}

/** La IP sin espacios si es válida; null si no lo es. */
export function normalizarIp(valor: string): string | null {
  const ip = valor.trim()
  return IPV4.test(ip) || esIpv6(ip) ? ip : null
}

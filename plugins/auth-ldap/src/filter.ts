/** Escapes a value for use inside an LDAP search filter (RFC 4515): `\ * ( )` and NUL. */
export function escapeFilterValue(value: string): string {
  let out = '';
  for (const ch of value) {
    switch (ch) {
      case '\\':
        out += '\\5c';
        break;
      case '*':
        out += '\\2a';
        break;
      case '(':
        out += '\\28';
        break;
      case ')':
        out += '\\29';
        break;
      case '\0':
        out += '\\00';
        break;
      default:
        out += ch;
    }
  }
  return out;
}

/** Replaces `{name}` placeholders by escaped values; an unknown placeholder is left as written. */
export function fillFilter(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (m, k: string) =>
    k in values ? escapeFilterValue(values[k] as string) : m,
  );
}

/** Value of the first RDN of a DN (`cn=Operators,ou=groups,dc=x` → `Operators`), unescaping `\,`. */
export function firstRdnValue(dn: string): string | undefined {
  const m = /^[^=,\\]+=((?:\\.|[^,\\])*)/.exec(dn);
  return m?.[1]?.replace(/\\(.)/g, '$1').trim();
}

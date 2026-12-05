/** 471: the name row is the person only; callers keep the full title on hover and aria. */
export const ROLE_SEPARATOR = ' — '

export function splitCardTitle(title: string): { name: string; role: string | null } {
  const i = title.indexOf(ROLE_SEPARATOR)
  return i > 0 ? { name: title.slice(0, i), role: title.slice(i) } : { name: title, role: null }
}

export function CardName({ title }: { title: string }) {
  return <>{splitCardTitle(title).name}</>
}

/** True if `field` (a models.go JSON field name) is in an `unparsed` list. */
export function isUnparsed(unparsed: string[] | undefined, field: string): boolean {
  return !!unparsed?.includes(field);
}

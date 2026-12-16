/** The account name's words: the part before "@", split at dots, dashes and underscores. */
function words(username: string): string[] {
  return username.split("@")[0].split(/[._-]+/).filter(Boolean);
}

/** "jane.doe@example.com" reads as "Jane Doe"; a one-word
 *  login ("admin", "jdoe@example.com") stays as it is, without the domain. */
export function displayName(username: string): string {
  const parts = words(username);
  if (parts.length < 2) return username.split("@")[0] || username;
  return parts.map((word) => word[0].toUpperCase() + word.slice(1)).join(" ");
}

/** Two letters for a two-word name, one for a one-word login. */
export function initials(username: string): string {
  const parts = words(username);
  if (parts.length === 0) return "?";
  return (parts.length >= 2 ? parts[0][0] + parts[1][0] : parts[0][0]).toUpperCase();
}

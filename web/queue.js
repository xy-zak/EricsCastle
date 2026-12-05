// The analysis queue's shape: the running game's id and how many wait. The Library and Analyse ask
// GET /api/analysis/queue again only when this changes, since a game queued in bulk has no event of its own until it
// runs. Takes a {running, queued} state or the socket's queue message (whose count is queuedCount).
export const queueShape = (q) => `${q?.running?.id || ""} ${q?.queued ?? q?.queuedCount ?? 0}`;

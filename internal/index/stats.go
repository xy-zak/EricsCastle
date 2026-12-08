package index

// Match is every row matching q's filters, in q's order (no paging), with Mine and You set: what Analyse all selected queues from.
func (x *Index) Match(q Query) []Row {
	m := newMatcher(q)
	var hits []hit
	x.eachHit(m, func(_ *entry, h hit, _ []int, ok bool) {
		if ok {
			hits = append(hits, h)
		}
	})
	sortHits(hits, q.Sort)
	out := make([]Row, len(hits))
	for i, h := range hits {
		out[i] = h.Row
	}
	return out
}

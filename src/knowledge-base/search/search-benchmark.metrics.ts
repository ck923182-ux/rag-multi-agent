export function computeRecallAtK(
  retrievedIds: readonly string[],
  relevantSet: ReadonlySet<string>,
  k: number,
): number {
  if (relevantSet.size === 0 || k <= 0) {
    return 0;
  }

  const topK = new Set(retrievedIds.slice(0, k));
  let hits = 0;

  for (const id of relevantSet) {
    if (topK.has(id)) {
      hits += 1;
    }
  }

  return hits / relevantSet.size;
}

export function computePrecisionAtK(
  retrievedIds: readonly string[],
  relevantSet: ReadonlySet<string>,
  k: number,
): number {
  if (k <= 0) {
    return 0;
  }

  const slice = retrievedIds.slice(0, k);
  const seen = new Set<string>();
  let hits = 0;

  for (const id of slice) {
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    if (relevantSet.has(id)) {
      hits += 1;
    }
  }

  return hits / k;
}

export function computeReciprocalRank(
  retrievedIds: readonly string[],
  relevantSet: ReadonlySet<string>,
  k: number,
): number {
  const slice = retrievedIds.slice(0, k);

  for (let index = 0; index < slice.length; index += 1) {
    const id = slice[index];
    if (id !== undefined && relevantSet.has(id)) {
      return 1 / (index + 1);
    }
  }

  return 0;
}

export function computeNdcgAtK(
  retrievedIds: readonly string[],
  relevantSet: ReadonlySet<string>,
  k: number,
  relevanceGrades?: Readonly<Record<string, number>>,
): number {
  if (relevantSet.size === 0 || k <= 0) {
    return 0;
  }

  const gainFor = (id: string): number => {
    if (!relevantSet.has(id)) {
      return 0;
    }
    const grade = relevanceGrades?.[id] ?? 1;
    return grade > 0 ? grade : 0;
  };

  let dcg = 0;
  const seen = new Set<string>();
  const slice = retrievedIds.slice(0, k);

  for (let index = 0; index < slice.length; index += 1) {
    const id = slice[index];
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);
    const rel = gainFor(id);
    if (rel > 0) {
      dcg += (2 ** rel - 1) / Math.log2(index + 2);
    }
  }

  const idealGains = Array.from(relevantSet)
    .map((id) => gainFor(id))
    .sort((a, b) => b - a)
    .slice(0, k);

  let idcg = 0;
  for (let index = 0; index < idealGains.length; index += 1) {
    const rel = idealGains[index] ?? 0;
    if (rel > 0) {
      idcg += (2 ** rel - 1) / Math.log2(index + 2);
    }
  }

  if (idcg === 0) {
    return 0;
  }

  return dcg / idcg;
}

export function computePercentile(
  values: readonly number[],
  percentile: number,
): number {
  if (values.length === 0) {
    return 0;
  }

  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((percentile / 100) * sorted.length) - 1;
  const index = Math.max(0, Math.min(sorted.length - 1, rank));

  return sorted[index] ?? 0;
}

export function roundMetric(value: number, decimals = 4): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

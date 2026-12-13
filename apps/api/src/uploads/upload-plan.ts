export interface CompletedMultipartPart {
  partNumber: number;
  etag: string;
}

export function normalizeCompleteMultipartParts(
  parts: readonly CompletedMultipartPart[],
  byteSize: number,
  partSize: number,
): CompletedMultipartPart[] | null {
  if (!Number.isSafeInteger(byteSize) || byteSize <= 0 || partSize <= 0) {
    return null;
  }
  const expectedPartCount = Math.ceil(byteSize / partSize);
  const sorted = [...parts].toSorted((left, right) => left.partNumber - right.partNumber);
  if (
    sorted.length !== expectedPartCount ||
    sorted.some(({ partNumber }, index) => partNumber !== index + 1)
  ) {
    return null;
  }
  return sorted;
}

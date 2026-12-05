type PageResponse<T> = {
  data: T[] | null;
  error: { message: string } | null;
};

export function fetchAllPages<T>(
  fetchPage: (from: number, to: number) => PromiseLike<PageResponse<T>>,
  pageSize?: number,
): Promise<T[]>;

export function useCreditStore(
  _userId: string | undefined,
  _enabled: boolean,
  _refresh: () => Promise<void>
) {
  return {
    products: [] as { id: string; label: string }[],
    busy: false,
    error: "",
    buy: async (_productId: string) => {},
    sync: async () => {},
  };
}

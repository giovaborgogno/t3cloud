import { BerthClient, BerthError, type InputOf, type Operation, type OutputOf } from "@berth/contract";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryKey,
  type UseQueryOptions,
} from "@tanstack/react-query";

export const client = new BerthClient({ baseUrl: window.location.origin, credentials: "include" });

export function call<Op extends Operation>(op: Op, input: InputOf<Op>) {
  return client.call(op, input);
}

export function errorMessage(error: unknown) {
  if (error instanceof BerthError) return error.message;
  if (error instanceof Error) return error.message;
  return "Something went wrong.";
}

export function isUnauthenticated(error: unknown) {
  return error instanceof BerthError && error.code === "unauthenticated";
}

export function opKey<Op extends Operation>(op: Op, input?: InputOf<Op>): QueryKey {
  return input === undefined ? [op.id] : [op.id, input];
}

type QueryExtras<Op extends Operation> = Omit<UseQueryOptions<OutputOf<Op>, Error>, "queryKey" | "queryFn">;

export function useOp<Op extends Operation>(op: Op, input: InputOf<Op>, options?: QueryExtras<Op>) {
  return useQuery<OutputOf<Op>, Error>({
    queryKey: opKey(op, input),
    queryFn: () => client.call(op, input),
    ...options,
  });
}

export function useOpMutation<Op extends Operation>(
  op: Op,
  options: { invalidates?: readonly Operation[]; onSuccess?: (output: OutputOf<Op>, input: InputOf<Op>) => void } = {},
) {
  const queryClient = useQueryClient();
  return useMutation<OutputOf<Op>, Error, InputOf<Op>>({
    mutationFn: (input) => client.call(op, input),
    onSuccess: async (output, input) => {
      await Promise.all((options.invalidates ?? []).map((other) => queryClient.invalidateQueries({ queryKey: [other.id] })));
      options.onSuccess?.(output, input);
    },
  });
}

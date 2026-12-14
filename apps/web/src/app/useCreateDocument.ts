import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { api } from '../api/client.ts';
import { navigate } from './router.ts';
import { refreshDocuments } from './queries.ts';

/** "New document": create an empty one and open it (its tab appears via the shell). */
export function useCreateDocument() {
  return useMutation({
    mutationFn: () => api.createDocument('# Untitled\n'),
    onSuccess: (doc) => {
      void refreshDocuments();
      navigate(`/d/${doc.id}`);
    },
    onError: (e) => toast.error(`Could not create a document: ${(e as Error).message}`),
  });
}

import {
    usePetCompanionActivityModel,
    type PetCompanionActivityModel,
} from '@/components/pets/activity';
import { useMergedPetCompanionActivityModel } from '@/components/pets/external/useMergedPetCompanionActivityModel';
import { useLocalChatActivityItems } from '@/desktop/local/useLocalChatActivityItems';

export type PetCompanionActivityState = PetCompanionActivityModel;

export function usePetCompanionActivityState(): PetCompanionActivityState {
    const managed = usePetCompanionActivityModel();
    const localItems = useLocalChatActivityItems();
    return useMergedPetCompanionActivityModel(managed, { localItems });
}

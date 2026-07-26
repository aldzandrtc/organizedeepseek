// store.ts - Preact context + useReducer for UI and data state management

import { createContext, createElement, type ComponentChildren } from 'preact';
import { useContext, useReducer } from 'preact/hooks';
import type {
  Folder,
  ChatSnapshot,
  ReviewSession,
  Settings,
} from '../shared/types';

// ============================================================
// AppState - combined UI + data state
// ============================================================

export interface AppState {
  // UI state
  /** null = "All Chats" (everything except the AI's useless folder). */
  selectedFolderId: string | null;
  expandedFolderIds: Set<string>;
  searchQuery: string;
  accountId: string | null;
  isLoading: boolean;
  error: string | null;

  // Data state (loaded from chrome.storage)
  folders: Folder[];
  chatFolders: Record<string, string | null>;
  chatSnapshots: Record<string, ChatSnapshot>;
  settings: Omit<Settings, 'apiKey'> & { apiKey: ''; hasApiKey: boolean };
  reviewSession: ReviewSession | null;
}

// ============================================================
// AppAction - all actions the reducer handles
// ============================================================

export type AppAction =
  | { type: 'SELECT_FOLDER'; folderId: string | null }
  | { type: 'TOGGLE_FOLDER_EXPAND'; folderId: string }
  | { type: 'SET_SEARCH_QUERY'; query: string }
  | { type: 'SET_ACCOUNT_ID'; accountId: string | null }
  | { type: 'SET_LOADING'; loading: boolean }
  | { type: 'SET_ERROR'; error: string | null }
  // Data loading actions
  | { type: 'SET_FOLDERS'; folders: Folder[] }
  | { type: 'SET_CHAT_SNAPSHOTS'; snapshots: Record<string, ChatSnapshot> }
  | { type: 'SET_CHAT_FOLDERS'; chatFolders: Record<string, string | null> }
  | { type: 'SET_SETTINGS'; settings: Omit<Settings, 'apiKey'> & { apiKey: ''; hasApiKey: boolean } }
  | { type: 'SET_REVIEW_SESSION'; session: ReviewSession | null };

// ============================================================
// Initial state
// ============================================================

const DEFAULT_SETTINGS_STUB: Omit<Settings, 'apiKey'> & { apiKey: ''; hasApiKey: boolean } = {
  apiKey: '',
  apiEndpoint: 'https://api.deepseek.com/v1',
  apiModel: 'deepseek-v4-pro',
  reviewPrompt: '',
  uselessConfidenceThreshold: 8,
  theme: 'auto',
  onboardingDismissed: false,
  hasApiKey: false,
};

export const initialState: AppState = {
  selectedFolderId: null,
  expandedFolderIds: new Set<string>(),
  searchQuery: '',
  accountId: null,
  isLoading: false,
  error: null,
  folders: [],
  chatFolders: {},
  chatSnapshots: {},
  settings: { ...DEFAULT_SETTINGS_STUB },
  reviewSession: null,
};

// ============================================================
// Reducer
// ============================================================

function toggleInSet(set: Set<string>, id: string): Set<string> {
  const next = new Set(set);
  if (next.has(id)) {
    next.delete(id);
  } else {
    next.add(id);
  }
  return next;
}

export function uiReducer(state: AppState, action: AppAction): AppState {
  switch (action.type) {
    // === Folders ===
    case 'SELECT_FOLDER':
      return {
        ...state,
        selectedFolderId: action.folderId,
        searchQuery: '',
      };
    case 'TOGGLE_FOLDER_EXPAND': {
      const nextExpanded = toggleInSet(state.expandedFolderIds, action.folderId);
      return { ...state, expandedFolderIds: nextExpanded };
    }

    // === Search ===
    case 'SET_SEARCH_QUERY':
      return { ...state, searchQuery: action.query };

    // === Account ===
    case 'SET_ACCOUNT_ID':
      return { ...state, accountId: action.accountId };

    // === Loading / Error ===
    case 'SET_LOADING':
      return { ...state, isLoading: action.loading };
    case 'SET_ERROR':
      return { ...state, error: action.error };

    // === Data loading ===
    case 'SET_FOLDERS':
      return { ...state, folders: action.folders };
    case 'SET_CHAT_SNAPSHOTS':
      return { ...state, chatSnapshots: action.snapshots };
    case 'SET_CHAT_FOLDERS':
      return { ...state, chatFolders: action.chatFolders };
    case 'SET_SETTINGS':
      return { ...state, settings: action.settings };
    case 'SET_REVIEW_SESSION':
      return { ...state, reviewSession: action.session };

    default:
      return state;
  }
}

// ============================================================
// Context
// ============================================================

export interface StoreContextValue {
  state: AppState;
  dispatch: (action: AppAction) => void;
}

const StoreContext = createContext<StoreContextValue>({
  state: initialState,
  dispatch: () => {
    /* noop */
  },
});

// ============================================================
// Provider
// ============================================================

export function StoreProvider({ children }: { children: ComponentChildren }) {
  const [state, dispatch] = useReducer(uiReducer, initialState);

  return createElement(
    StoreContext.Provider,
    { value: { state, dispatch } },
    children
  );
}

// ============================================================
// Hook
// ============================================================

export function useStore(): StoreContextValue {
  const context = useContext(StoreContext);
  if (!context) {
    throw new Error('useStore must be used within a StoreProvider');
  }
  return context;
}

export { StoreContext };

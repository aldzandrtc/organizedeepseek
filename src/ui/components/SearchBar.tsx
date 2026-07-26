// SearchBar.tsx - Search input with clear button

import { useCallback } from 'preact/hooks';
import { useStore } from '../store';

export function SearchBar() {
  const { state, dispatch } = useStore();

  const handleInput = useCallback(
    (e: Event) => {
      const target = e.target as HTMLInputElement;
      dispatch({ type: 'SET_SEARCH_QUERY', query: target.value });
    },
    [dispatch]
  );

  const handleClear = useCallback(() => {
    dispatch({ type: 'SET_SEARCH_QUERY', query: '' });
  }, [dispatch]);

  return (
    <div className="dso-search" role="search">
      <span className="dso-search-icon" aria-hidden="true">
        <svg viewBox="0 0 16 16" fill="currentColor">
          <path d="M11.742 10.344a6.5 6.5 0 10-1.397 1.398h-.001l3.85 3.85a1 1 0 001.415-1.414l-3.85-3.85-.017.016zm-5.242.156a5 5 0 110-10 5 5 0 010 10z" />
        </svg>
      </span>
      <input
        className="dso-search-input"
        type="search"
        placeholder="Search chats..."
        value={state.searchQuery}
        onInput={handleInput}
        aria-label="Search chats"
      />
      {state.searchQuery && (
        <button
          className="dso-search-clear"
          onClick={handleClear}
          aria-label="Clear search"
        >
          <svg viewBox="0 0 16 16" fill="currentColor">
            <path d="M4.646 4.646a.5.5 0 01.708 0L8 7.293l2.646-2.647a.5.5 0 01.708.708L8.707 8l2.647 2.646a.5.5 0 01-.708.708L8 8.707l-2.646 2.647a.5.5 0 01-.708-.708L7.293 8 4.646 5.354a.5.5 0 010-.708z" />
          </svg>
        </button>
      )}
    </div>
  );
}

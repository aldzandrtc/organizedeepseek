// PrivacyNotice.tsx - Small info box about data privacy for AI review

import { useStore } from '../store';

export function PrivacyNotice() {
  const { state } = useStore();
  const endpoint = state.settings.apiEndpoint || 'https://api.deepseek.com/v1';

  return (
    <div className="dso-privacy-notice" role="note" aria-label="Privacy notice">
      <span className="dso-privacy-notice-icon" aria-hidden="true">
        <svg viewBox="0 0 16 16" fill="currentColor">
          <path d="M8 1a7 7 0 100 14A7 7 0 008 1zM7 5h2v4H7V5zm0 5h2v2H7v-2z" />
        </svg>
      </span>
      <span className="dso-privacy-notice-text">
        Chat titles <strong>and a short excerpt of each conversation's opening
        messages</strong> will be sent to <strong>{endpoint}</strong> for
        analysis.{' '}
        <a
          className="dso-privacy-link"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            // Navigate to settings tab - this would open options page
            chrome.runtime.openOptionsPage?.();
          }}
        >
          Settings
        </a>
      </span>
    </div>
  );
}

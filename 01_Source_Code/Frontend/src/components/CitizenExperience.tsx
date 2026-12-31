import React, { lazy, Suspense, useEffect, useState } from 'react';
import { Compass, ListChecks, MessageSquareText, Sparkles } from 'lucide-react';
import { AnimatedTabs } from '../../components/ui/animated-tabs';
import type {
  AssistantPrefillDraft,
  AuthUser,
  Grievance,
  LanguageCode,
} from '../../../Other_Files/shared/types';
import { L, UI } from '../design/copy';
import type { VariantId } from '../design/variants';
import { SimpleCitizenFlow } from './SimpleCitizenFlow';

const CitizenPortal = lazy(() => import('./CitizenPortal').then((m) => ({ default: m.CitizenPortal })));
const NyayaAssistantPanel = lazy(() =>
  import('./NyayaAssistantPanel').then((m) => ({ default: m.NyayaAssistantPanel }))
);
const CivicIssueMapPanel = lazy(() =>
  import('./CivicIssueMapPanel').then((m) => ({ default: m.CivicIssueMapPanel }))
);

const LANG_STORAGE_KEY = 'nyayaflow.lang.v1';

function readInitialLang(): LanguageCode {
  try {
    const saved = typeof window !== 'undefined' ? window.localStorage.getItem(LANG_STORAGE_KEY) : null;
    if (saved === 'mr' || saved === 'hi' || saved === 'en') return saved;
  } catch {
    // ignore storage errors
  }
  return 'mr';
}

interface CitizenExperienceProps {
  grievances: Grievance[];
  selectedId: string | null;
  onSelectGrievance: (id: string) => void;
  onRefreshAll: () => Promise<void>;
  onGrievanceUpdated?: (g: Grievance, replaceId?: string) => void;
  onRemoveGrievance?: (id: string) => void;
  authUser?: AuthUser | null;
  fullWidth?: boolean;
  variant: VariantId;
}

/**
 * Defaults to the zero-literacy, voice-first SimpleCitizenFlow.
 * Includes Nyaya AI Citizen Assistant, Interactive Civic Issue Map,
 * and full CitizenPortal one tap away without replacing any existing flow.
 */
export const CitizenExperience: React.FC<CitizenExperienceProps> = ({
  grievances,
  selectedId,
  onSelectGrievance,
  onRefreshAll,
  onGrievanceUpdated,
  onRemoveGrievance,
  authUser = null,
  fullWidth = false,
  variant,
}) => {
  const [mode, setMode] = useState<'simple' | 'advanced' | 'assistant' | 'map'>('simple');
  const [lang, setLang] = useState<LanguageCode>(readInitialLang);
  const [prefillDraft, setPrefillDraft] = useState<AssistantPrefillDraft | null>(null);
  const [prefillNonce, setPrefillNonce] = useState(0);

  useEffect(() => {
    try {
      window.localStorage.setItem(LANG_STORAGE_KEY, lang);
    } catch {
      // ignore storage errors
    }
  }, [lang]);

  const handleAssistantPrefill = (draft: AssistantPrefillDraft) => {
    setPrefillDraft(draft);
    setPrefillNonce((n) => n + 1);
    setMode('simple');
  };

  return (
    <div className={fullWidth ? 'w-full' : 'h-full'}>
      <div className="nf-flow-topbar" lang={lang}>
        <AnimatedTabs<'simple' | 'advanced' | 'assistant' | 'map'>
          ariaLabel="Citizen portal mode"
          className="[&>button]:min-h-11 [&>button]:text-sm max-sm:w-full max-sm:[&>button]:px-1"
          value={mode}
          onChange={setMode}
          items={[
            { id: 'simple', label: L(lang, UI.simple), icon: <Sparkles size={16} aria-hidden /> },
            { id: 'advanced', label: L(lang, UI.advanced), icon: <ListChecks size={16} aria-hidden /> },
            {
              id: 'assistant',
              label: lang === 'mr' ? 'AI सहाय्यक' : lang === 'hi' ? 'AI सहायक' : 'AI Assistant',
              icon: <MessageSquareText size={16} aria-hidden />,
            },
            {
              id: 'map',
              label: lang === 'mr' ? 'समस्या नकाशा' : lang === 'hi' ? 'समस्या मानचित्र' : 'Civic Map',
              icon: <Compass size={16} aria-hidden />,
            },
          ]}
        />
        <span className="text-xs nf-muted hidden sm:inline">
          {lang === 'mr'
            ? 'आवाज-प्रथम · मराठी / हिंदी / English · ऑफलाइन चालते'
            : lang === 'hi'
              ? 'आवाज़-प्रथम · मराठी / हिंदी / English · ऑफलाइन चलता है'
              : 'Voice-first · मराठी / हिंदी / English · works offline'}
        </span>
      </div>

      {mode === 'simple' ? (
        <SimpleCitizenFlow
          grievances={grievances}
          selectedId={selectedId}
          onSelectGrievance={onSelectGrievance}
          onRefreshAll={onRefreshAll}
          onGrievanceUpdated={onGrievanceUpdated}
          onRemoveGrievance={onRemoveGrievance}
          authUser={authUser}
          variant={variant}
          lang={lang}
          onLangChange={setLang}
          prefillDraft={prefillDraft}
          prefillNonce={prefillNonce}
        />
      ) : (
        <Suspense
          fallback={
            <div role="status" className="p-6 text-center text-xs text-[#55544F] tactile-card rounded-2xl">
              Loading view…
            </div>
          }
        >
          {mode === 'advanced' ? (
            <CitizenPortal
              grievances={grievances}
              selectedId={selectedId}
              onSelectGrievance={onSelectGrievance}
              onRefreshAll={onRefreshAll}
              onGrievanceUpdated={onGrievanceUpdated}
              onRemoveGrievance={onRemoveGrievance}
              authUser={authUser}
              fullWidth={fullWidth}
              lang={lang}
              onLangChange={setLang}
              prefillDraft={prefillDraft}
              prefillNonce={prefillNonce}
            />
          ) : mode === 'assistant' ? (
            <NyayaAssistantPanel
              lang={lang}
              onLangChange={setLang}
              grievances={grievances}
              authUser={authUser}
              onPrefillComplaint={handleAssistantPrefill}
              onSelectGrievance={onSelectGrievance}
            />
          ) : (
            <CivicIssueMapPanel lang={lang} />
          )}
        </Suspense>
      )}
    </div>
  );
};

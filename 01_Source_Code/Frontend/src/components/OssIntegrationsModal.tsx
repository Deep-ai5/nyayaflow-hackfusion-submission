import React, { useEffect, useState } from 'react';
import { apiJson } from '../api/client';
import { SvgCheckBadge, SvgNodeGraph, SvgShieldSeal } from './icons/BespokeIcons';

interface OssIntegrationsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const OssIntegrationsModal: React.FC<OssIntegrationsModalProps> = ({ isOpen, onClose }) => {
  const [activeTab, setActiveTab] = useState<'hermes' | 'openclaw' | 'opencode'>('hermes');
  const [testResult, setTestResult] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleTestApiTool = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const data = await apiJson<Record<string, unknown>>('/api/v1/tools/execute', {
        method: 'POST',
        body: JSON.stringify({
          tool_name: 'get_category_rules',
          arguments: { category_id: 'C010' },
          actor: 'AI_SYSTEM',
        }),
      });
      setTestResult(JSON.stringify(data, null, 2));
    } catch (err: any) {
      setTestResult(`Error: ${err.message}`);
    } finally {
      setTesting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-xs"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-3xl bg-[#F4F3F0] border border-[#DCD9D2] rounded-2xl p-6 shadow-2xl overflow-hidden text-[#1E1E1C] max-h-[90vh] flex flex-col animate-drawer-in">
        {/* Header */}
        <div className="flex items-center justify-between pb-4 border-b border-[#D4DFDA]">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-[#1E1E1C] text-white flex items-center justify-center shadow-2xs">
              <SvgNodeGraph className="w-4 h-4" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-serif-editorial font-bold text-[#1E1E1C]">
                  Open-source agent adapters
                </h2>
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-[#E8EFEA] text-[#1E1E1C] border border-[#DCD9D2]">
                  NyayaFlow · MIT
                </span>
              </div>
              <p className="text-xs text-[#55544F]">
                NyayaFlow adapts patterns from Nous Research’s Hermes Agent, OpenClaw and OpenCode. The optional Python adapters call the REST API. The server runs independently of these agents.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#55544F] hover:text-[#1E1E1C] hover:bg-[#E8EFEA] transition-colors"
          >
            &times;
          </button>
        </div>

        {/* Tab switcher */}
        <div className="flex items-center gap-2 my-4 border-b border-[#D4DFDA] pb-2">
          {[
            { id: 'hermes', label: 'NousResearch Hermes Agent', tag: 'Tool Calling' },
            { id: 'openclaw', label: 'OpenClaw', tag: 'Citizen confirmation' },
            { id: 'opencode', label: 'OpenCode / MCP', tag: 'Skill Manifest' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id as any)}
              className={`px-3 py-1.5 rounded-xl text-xs font-mono transition-[background-color,border-color,color,opacity,transform,box-shadow] flex items-center gap-2 ${
                activeTab === tab.id
                  ? 'bg-[#1E1E1C] text-white font-semibold shadow-2xs'
                  : 'bg-[#E8EFEA] text-[#55544F] hover:bg-[#D4DFDA]'
              }`}
            >
              <span>{tab.label}</span>
              <span className="text-[10px] opacity-70">({tab.tag})</span>
            </button>
          ))}
        </div>

        {/* Tab Content */}
        <div className="flex-1 overflow-y-auto space-y-4 pr-1 text-xs">
          {activeTab === 'hermes' && (
            <div className="space-y-3">
              <div className="p-3.5 rounded-xl bg-[#FFFFFF] border border-[#D4DFDA] leading-relaxed">
                <h3 className="font-bold text-sm text-[#1E1E1C] mb-1">
                  Hermes Agent tools
                </h3>
                <p className="text-[#55544F] mb-2">
                  The manifest in <code className="bg-[#E8EFEA] px-1 rounded">Other_Files/integrations/hermes-agent/nyayaflow_tools.py</code> registers three reads. The host must approve each write separately. Filing also requires citizen confirmation.
                </p>
                <div className="grid grid-cols-2 gap-2 text-[11px] font-mono my-2">
                  <div className="p-2 rounded-lg bg-[#F4F3F0] border border-[#D4DFDA]">
                    <span className="text-[#1C7A4C] font-bold">Read tools:</span>
                    <ul className="list-disc list-inside mt-1 text-[#55544F]">
                      <li>get_category_rules</li>
                      <li>search_historical_cases</li>
                      <li>inspect_public_sanitized_trace</li>
                    </ul>
                  </div>
                  <div className="p-2 rounded-lg bg-[#F4F3F0] border border-[#D4DFDA]">
                    <span className="text-[#1E1E1C] font-bold">Writes requiring host approval:</span>
                    <ul className="list-disc list-inside mt-1 text-[#55544F]">
                      <li>submit_confirmed_grievance</li>
                      <li>create_policy_gated_work_order</li>
                    </ul>
                  </div>
                </div>
              </div>

              {/* The browser calls the HTTP tool broker directly. */}
              <div className="p-3.5 rounded-xl bg-[#FFFFFF] border border-[#D4DFDA]">
                <div className="flex items-center justify-between mb-2">
                  <span className="font-mono font-bold text-xs text-[#1E1E1C]">
                    NyayaFlow API · POST /api/v1/tools/execute
                  </span>
                  <button
                    type="button"
                    onClick={handleTestApiTool}
                    disabled={testing}
                    className="tactile-btn-primary px-3 py-1 text-xs text-white rounded-full font-mono flex items-center gap-1.5"
                  >
                    {testing ? 'Loading…' : 'Read C010 rules'}
                  </button>
                </div>
                {testResult && (
                  <pre className="p-3 rounded-lg bg-[#1E1E1C] text-[#D4DFDA] font-mono text-[10px] overflow-x-auto max-h-48">
                    {testResult}
                  </pre>
                )}
              </div>
            </div>
          )}

          {activeTab === 'openclaw' && (
            <div className="space-y-3">
              <div className="p-3.5 rounded-xl bg-[#FFFFFF] border border-[#D4DFDA] leading-relaxed">
                <h3 className="font-bold text-sm text-[#1E1E1C] mb-1">
                  OpenClaw citizen instructions (<code className="bg-[#E8EFEA] px-1 rounded">SOUL.md</code>)
                </h3>
                <p className="text-[#55544F] mb-2">
                  The Python adapter parses WhatsApp and Telegram events. The host must verify the sender, bind a citizen account and deliver replies. NyayaFlow’s built-in Telegram bot runs separately.
                </p>
                <div className="space-y-2 my-2 text-[11px]">
                  <div className="p-2 rounded-lg bg-[#DDF1E5] border border-[#BFE3CD] flex items-start gap-2">
                    <SvgCheckBadge className="w-4 h-4 text-[#1C7A4C] shrink-0 mt-0.5" />
                    <span><strong>Citizen confirmation:</strong> The adapter returns a draft for review and waits for a positive reply from the same sender before filing.</span>
                  </div>
                  <div className="p-2 rounded-lg bg-[#FBE7E1] border border-[#F3C4B7] flex items-start gap-2">
                    <SvgShieldSeal className="w-4 h-4 text-[#C81E1E] shrink-0 mt-0.5" />
                    <span><strong>Protected cases:</strong> Staff views withhold the reporter’s identity and original narrative. Public summaries are restricted.</span>
                  </div>
                  <div className="p-2 rounded-lg bg-[#F4F3F0] border border-[#D4DFDA] flex items-start gap-2">
                    <SvgNodeGraph className="w-4 h-4 text-[#55544F] shrink-0 mt-0.5" />
                    <span><strong>Alert delivery:</strong> With live delivery enabled, eligible alerts can reach configured destinations. Protected case alerts stay internal. Outbox receipts show provider responses.</span>
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'opencode' && (
            <div className="space-y-3">
              <div className="p-3.5 rounded-xl bg-[#FFFFFF] border border-[#D4DFDA] leading-relaxed">
                <h3 className="font-bold text-sm text-[#1E1E1C] mb-1">
                  OpenCode and Model Context Protocol (<code className="bg-[#E8EFEA] px-1 rounded">SKILL.md</code>)
                </h3>
                <p className="text-[#55544F] mb-2">
                  The standalone Python MCP server offers three read tools over standard input and output. An embedded host can enable writes with a per-call approval callback. NyayaFlow’s TypeScript policy engine enforces the applicable rules on the server.
                </p>
                <div className="p-3 rounded-lg bg-[#1E1E1C] text-[#D4DFDA] font-mono text-[10px] overflow-x-auto">
                  python Other_Files/integrations/hermes-opencode/mcp_server.py
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="pt-4 border-t border-[#D4DFDA] flex items-center justify-between text-xs text-[#55544F]">
          <span>Each upstream project retains its own license.</span>
          <button
            type="button"
            onClick={onClose}
            className="tactile-btn-secondary px-4 py-1.5 rounded-full font-medium"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};

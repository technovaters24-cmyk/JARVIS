import React from 'react';
import type { ActionApprovalPromptDTO } from '@shared/types';
import { ShieldAlert, Check, X } from 'lucide-react';

interface ActionApprovalModalProps {
  prompt: ActionApprovalPromptDTO | null;
  onApprove: (approvalId: string) => void;
  onReject: (approvalId: string) => void;
}

export const ActionApprovalModal: React.FC<ActionApprovalModalProps> = ({
  prompt,
  onApprove,
  onReject,
}) => {
  if (!prompt) return null;

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        backgroundColor: 'rgba(2, 6, 12, 0.78)',
        backdropFilter: 'blur(4px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px',
      }}
    >
      <div
        className="hud-panel hud-corner-cut-sm"
        style={{
          width: '100%',
          maxWidth: '480px',
          backgroundColor: 'rgba(7, 16, 28, 0.96)',
          border: '1px solid rgba(255, 170, 0, 0.55)',
          boxShadow: '0 0 28px rgba(255, 170, 0, 0.2)',
          padding: '20px 22px',
          display: 'flex',
          flexDirection: 'column',
          gap: '14px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <ShieldAlert size={20} color="#ffaa00" />
          <h3
            style={{
              fontFamily: 'var(--font-orbitron)',
              fontSize: '14px',
              color: '#ffdd88',
              letterSpacing: '1.2px',
            }}
          >
            ACTION APPROVAL REQUIRED
          </h3>
        </div>

        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '8px',
            fontFamily: 'var(--font-mono)',
            fontSize: '11px',
            color: '#c9e8f5',
            backgroundColor: 'rgba(2, 6, 12, 0.7)',
            border: '1px solid rgba(0, 243, 255, 0.2)',
            padding: '12px',
            borderRadius: '4px',
          }}
        >
          <div>
            <span style={{ color: '#6aa3bd' }}>ACTION: </span>
            <span style={{ color: '#00f3ff', fontWeight: 700 }}>{prompt.actionName}</span>
          </div>
          <div>
            <span style={{ color: '#6aa3bd' }}>TARGET: </span>
            <span>{prompt.targetResource}</span>
          </div>
          <div>
            <span style={{ color: '#6aa3bd' }}>REASON: </span>
            <span>{prompt.reason}</span>
          </div>
          <div>
            <span style={{ color: '#6aa3bd' }}>EFFECT: </span>
            <span>{prompt.expectedEffect}</span>
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
          <button
            type="button"
            onClick={() => onReject(prompt.approvalId)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '5px',
              padding: '7px 14px',
              borderRadius: '3px',
              backgroundColor: 'rgba(255, 42, 75, 0.16)',
              border: '1px solid #ff2a4b',
              color: '#ff6b82',
              fontFamily: 'var(--font-orbitron)',
              fontSize: '11px',
              cursor: 'pointer',
            }}
          >
            <X size={13} />
            <span>REJECT</span>
          </button>

          <button
            type="button"
            onClick={() => onApprove(prompt.approvalId)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '5px',
              padding: '7px 14px',
              borderRadius: '3px',
              backgroundColor: 'rgba(0, 255, 170, 0.18)',
              border: '1px solid #00ffaa',
              color: '#00ffaa',
              fontFamily: 'var(--font-orbitron)',
              fontSize: '11px',
              cursor: 'pointer',
            }}
          >
            <Check size={13} />
            <span>APPROVE</span>
          </button>
        </div>
      </div>
    </div>
  );
};

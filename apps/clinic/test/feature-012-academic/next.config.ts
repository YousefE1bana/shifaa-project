import type { NextConfig } from 'next';
import { PHASE_DEVELOPMENT_SERVER } from 'next/constants';

export default function configuration(phase: string): NextConfig {
  if (phase !== PHASE_DEVELOPMENT_SERVER) {
    throw new Error('The F012 academic fixture runs only as a loopback development workspace.');
  }

  return { agentRules: false, devIndicators: false };
}

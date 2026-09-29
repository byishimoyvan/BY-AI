export interface Permission {
  id: string;
  userId: string;
  resource: string;
  action: string;
  granted: boolean;
  scope?: string;
}

export interface ApprovalRequest {
  id: string;
  userId: string;
  sessionId: string;
  toolId: string;
  risk: 'SAFE' | 'APPROVAL_REQUIRED' | 'BLOCKED';
  reason: string;
  status: 'pending' | 'approved' | 'denied';
  input: any;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

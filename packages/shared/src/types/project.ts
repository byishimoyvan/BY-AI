export interface Project {
  id: string;
  name: string;
  description?: string;
  path: string;
  language?: string;
  framework?: string;
  ownerId: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProjectFile {
  id: string;
  projectId: string;
  path: string;
  content?: string;
  language?: string;
  modified: boolean;
  lastModified: Date;
}

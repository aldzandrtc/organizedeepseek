// schema.ts - Data shape defaults

import type { Folder } from './types';
import { nanoid, isoNow } from './utils';

export function createFolder(
  name: string,
  parentId: string | null = null,
  sortOrder = 0
): Folder {
  return {
    id: `folder_${nanoid()}`,
    name: name.slice(0, 50),
    parentId,
    createdAt: isoNow(),
    sortOrder,
  };
}

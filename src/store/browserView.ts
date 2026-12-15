import { create } from 'zustand';

import type { BrowseJob } from '@/lib/browser';

/** The browser run shown on the full-screen /browser screen. `job` is null once it's gone (the screen closes). */
export const useBrowserView = create<{ job: BrowseJob | null; onClose?: () => void; private?: boolean }>(() => ({ job: null }));

export const openBrowserView = (job: BrowseJob, onClose?: () => void, privateChat = false) => useBrowserView.setState({ job, onClose, private: privateChat });

/** Live updates for the run on screen; other runs are ignored. */
export const updateBrowserView = (job: BrowseJob) => {
  if (useBrowserView.getState().job?.id === job.id) useBrowserView.setState({ job });
};

export const endBrowserView = (id: string) => {
  if (useBrowserView.getState().job?.id === id) useBrowserView.setState({ job: null, onClose: undefined, private: false });
};

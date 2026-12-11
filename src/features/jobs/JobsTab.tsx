import React, { useMemo, useState } from 'react';
import { Activity, Trash2 } from 'lucide-react';
import { JobsListPanel } from '../../shell/BottomDock';
import { isJobActive } from '../../state/jobsTypes';
import { useWorkbench } from '../../state/WorkbenchContext';
import { Button, EmptyState, SegmentedControl, Toolbar } from '../../ui';

type JobFilter = 'all' | 'active' | 'finished' | 'failed';

export const JobsTab: React.FC = () => {
  const { jobs, dismissFinishedJobs } = useWorkbench();
  const [filter, setFilter] = useState<JobFilter>('all');

  const filtered = useMemo(() => {
    switch (filter) {
      case 'active':
        return jobs.filter((j) => isJobActive(j.status));
      case 'finished':
        return jobs.filter((j) => j.status === 'completed');
      case 'failed':
        return jobs.filter(
          (j) =>
            j.status === 'failed' ||
            j.status === 'completed_with_errors' ||
            j.status === 'cancelled'
        );
      default:
        return jobs;
    }
  }, [filter, jobs]);

  const hasFinished = jobs.some((j) => !isJobActive(j.status));

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-app">
      <Toolbar className="justify-between bg-panel">
        <div className="flex items-center gap-2">
          <Activity className="w-4 h-4 text-accent" />
          <span className="text-[13px] font-semibold text-fg">Background Jobs</span>
          <SegmentedControl<JobFilter>
            ariaLabel="Filter background jobs"
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all', label: `All (${jobs.length})` },
              {
                value: 'active',
                label: `Active (${jobs.filter((j) => isJobActive(j.status)).length})`,
              },
              {
                value: 'finished',
                label: `Completed (${jobs.filter((j) => j.status === 'completed').length})`,
              },
              {
                value: 'failed',
                label: `Errors (${
                  jobs.filter(
                    (j) => j.status === 'failed' || j.status === 'completed_with_errors'
                  ).length
                })`,
              },
            ]}
          />
        </div>

        {hasFinished && (
          <Button variant="secondary" size="sm" onClick={dismissFinishedJobs}>
            <Trash2 className="w-3.5 h-3.5" />
            <span>Dismiss finished</span>
          </Button>
        )}
      </Toolbar>

      <div className="flex-1 min-h-0 overflow-y-auto p-4">
        <div className="max-w-4xl mx-auto">
          {filtered.length === 0 ? (
            <EmptyState
              icon={<Activity className="w-8 h-8" />}
              title="No jobs matching this filter"
              description="Uploads, 8-way concurrent batches, catalog metadata hydration, and local CBZ downloads all report live progress here and in the bottom dock."
            />
          ) : (
            <JobsListPanel jobs={filtered} />
          )}
        </div>
      </div>
    </div>
  );
};

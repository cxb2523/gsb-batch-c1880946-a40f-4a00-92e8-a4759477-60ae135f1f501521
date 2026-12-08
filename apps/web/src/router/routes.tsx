import { Result } from 'antd';
import type { PermissionCode } from '@video/contracts';
import { type ReactNode, Suspense, lazy } from 'react';
import { type RouteObject, createBrowserRouter } from 'react-router';

const RouteGuard = lazy(() =>
  import('../auth/RouteGuard.js').then(({ RouteGuard }) => ({ default: RouteGuard })),
);
const BasicLayout = lazy(() =>
  import('../layouts/BasicLayout.js').then(({ BasicLayout }) => ({ default: BasicLayout })),
);
const Workspace = lazy(() =>
  import('../pages/Workspace.js').then(({ Workspace }) => ({ default: Workspace })),
);
const Assets = lazy(() =>
  import('../pages/assets/Assets.js').then(({ Assets }) => ({ default: Assets })),
);
const Projects = lazy(() =>
  import('../pages/projects/Projects.js').then(({ Projects }) => ({ default: Projects })),
);
const SortWorkbench = lazy(() =>
  import('../pages/projects/SortWorkbench.js').then(({ SortWorkbench }) => ({
    default: SortWorkbench,
  })),
);
const ProjectVersions = lazy(() =>
  import('../pages/editor/ProjectVersions.js').then(({ ProjectVersions }) => ({
    default: ProjectVersions,
  })),
);
const Editor = lazy(() =>
  import('../pages/editor/Editor.js').then(({ Editor }) => ({ default: Editor })),
);
const Grading = lazy(() =>
  import('../pages/editor/Grading.js').then(({ Grading }) => ({ default: Grading })),
);
const ReviewPage = lazy(() =>
  import('../pages/review/ReviewPage.js').then(({ ReviewPage }) => ({ default: ReviewPage })),
);
const ApprovalTasks = lazy(() =>
  import('../pages/review/ApprovalsPage.js').then(({ ApprovalTasksPage }) => ({
    default: ApprovalTasksPage,
  })),
);
const ApprovalDetail = lazy(() =>
  import('../pages/review/ApprovalsPage.js').then(({ ApprovalDetailPage }) => ({
    default: ApprovalDetailPage,
  })),
);
const ApprovalHistory = lazy(() =>
  import('../pages/review/ApprovalsPage.js').then(({ ApprovalHistoryPage }) => ({
    default: ApprovalHistoryPage,
  })),
);
const ApprovalTemplates = lazy(() =>
  import('../pages/review/ApprovalTemplatesPage.js').then(({ ApprovalTemplatesPage }) => ({
    default: ApprovalTemplatesPage,
  })),
);
const Login = lazy(() => import('../pages/Login.js').then(({ Login }) => ({ default: Login })));
const Publish = lazy(() =>
  import('../pages/publish/PublishPage.js').then(({ PublishPage }) => ({ default: PublishPage })),
);
const PlatformAccounts = lazy(() =>
  import('../pages/publish/PlatformAccountsPage.js').then(({ PlatformAccountsPage }) => ({
    default: PlatformAccountsPage,
  })),
);
const MockPublish = lazy(() =>
  import('../pages/publish/MockPublishPage.js').then(({ MockPublishPage }) => ({
    default: MockPublishPage,
  })),
);
const Masters = lazy(() =>
  import('../pages/masters/MastersPage.js').then(({ MastersPage }) => ({ default: MastersPage })),
);
const MasterSpecs = lazy(() =>
  import('../pages/masters/MasterSpecsPage.js').then(({ MasterSpecsPage }) => ({
    default: MasterSpecsPage,
  })),
);
const Users = lazy(() =>
  import('../pages/admin/Users.js').then(({ Users }) => ({ default: Users })),
);
const Roles = lazy(() =>
  import('../pages/admin/Roles.js').then(({ Roles }) => ({ default: Roles })),
);
const Departments = lazy(() =>
  import('../pages/admin/Departments.js').then(({ Departments }) => ({ default: Departments })),
);

export const routeLoading = <p role="status">正在加载页面…</p>;

const aiPages = {
  workflows: lazy(() =>
    import('../pages/ai/WorkflowLibrary.js').then(({ WorkflowLibrary }) => ({
      default: WorkflowLibrary,
    })),
  ),
  editor: lazy(() =>
    import('../pages/ai/WorkflowEditor.js').then(({ WorkflowEditor }) => ({
      default: WorkflowEditor,
    })),
  ),
  versions: lazy(() =>
    import('../pages/ai/WorkflowVersions.js').then(({ WorkflowVersions }) => ({
      default: WorkflowVersions,
    })),
  ),
  jobs: lazy(() =>
    import('../pages/ai/JobsPage.js').then(({ JobsPage }) => ({ default: JobsPage })),
  ),
  queue: lazy(() =>
    import('../pages/ai/JobsPage.js').then(({ AIQueuePage }) => ({ default: AIQueuePage })),
  ),
  providers: lazy(() =>
    import('../pages/ai/AIAdminPages.js').then(({ ProvidersPage }) => ({ default: ProvidersPage })),
  ),
  models: lazy(() =>
    import('../pages/ai/AIAdminPages.js').then(({ ModelsPage }) => ({ default: ModelsPage })),
  ),
};

const guarded = (permission: PermissionCode, page: ReactNode) => (
  <Suspense fallback={routeLoading}>
    <RouteGuard permission={permission}>{page}</RouteGuard>
  </Suspense>
);

const aiRoutes = (
  [
    ['masters', 'master:read', Masters],
    ['masters/specs', 'master:read', MasterSpecs],
    ['publish', 'publish:read', Publish],
    ['publish/mock/:id', 'publish:read', MockPublish],
    ['platform-accounts', 'platform_account:read', PlatformAccounts],
    ['ai/workflows', 'ai_workflow:read', aiPages.workflows],
    ['ai/workflows/:id', 'ai_workflow:read', aiPages.editor],
    ['ai/workflows/:id/versions', 'ai_workflow:read', aiPages.versions],
    ['ai/jobs', 'ai_job:read', aiPages.jobs],
    ['ai/queue', 'ai_job:read', aiPages.queue],
    ['ai/providers', 'ai_provider:read', aiPages.providers],
    ['ai/models', 'ai_model:read', aiPages.models],
  ] as const satisfies ReadonlyArray<readonly [string, PermissionCode, typeof aiPages.jobs]>
).map(([path, permission, Page]) => ({
  path,
  element: guarded(permission, <Page />),
}));

/**
 * 路由表。深链接与权限路由的回归测试直接针对**这份表**断言，
 * 不另写一份副本，避免「测试路径与实际路由不一致」造成的假绿。
 */
export const routes: RouteObject[] = [
  {
    path: '/login',
    element: (
      <Suspense fallback={routeLoading}>
        <Login />
      </Suspense>
    ),
  },
  {
    path: '/',
    element: (
      <Suspense fallback={routeLoading}>
        <RouteGuard>
          <BasicLayout />
        </RouteGuard>
      </Suspense>
    ),
    errorElement: <Result status="500" title="页面加载失败" />,
    children: [
      ...aiRoutes,
      {
        index: true,
        element: (
          <Suspense fallback={routeLoading}>
            <Workspace />
          </Suspense>
        ),
      },
      {
        path: 'assets',
        element: guarded('asset:read', <Assets />),
      },
      {
        path: 'projects',
        element: guarded('project:read', <Projects />),
      },
      {
        path: 'projects/:id/sort',
        element: guarded('bin:read', <SortWorkbench />),
      },
      {
        path: 'projects/:id/versions',
        element: guarded('version:read', <ProjectVersions />),
      },
      {
        path: 'projects/:id/versions/:vid',
        element: guarded('version:read', <Editor />),
      },
      {
        path: 'projects/:id/versions/:vid/color',
        element: guarded('grade:write', <Grading />),
      },
      {
        path: 'projects/:id/versions/:vid/review',
        element: guarded('comment:read', <ReviewPage />),
      },
      {
        path: 'projects/:id/versions/:vid/approval',
        element: guarded('approval:read', <ApprovalHistory />),
      },
      {
        path: 'approvals',
        element: guarded('approval:read', <ApprovalTasks />),
      },
      {
        path: 'approvals/:instance',
        element: guarded('approval:read', <ApprovalDetail />),
      },
      {
        path: 'admin/approval-templates',
        element: guarded('approval:template_write', <ApprovalTemplates />),
      },
      {
        path: 'admin/users',
        element: guarded('user:read', <Users />),
      },
      {
        path: 'admin/departments',
        element: guarded('department:read', <Departments />),
      },
      {
        path: 'admin/roles',
        element: guarded('role:read', <Roles />),
      },
      { path: '*', element: <Result status="404" title="页面不存在" /> },
    ],
  },
];

export function createAppRouter() {
  return createBrowserRouter(routes, { basename: import.meta.env.BASE_URL });
}

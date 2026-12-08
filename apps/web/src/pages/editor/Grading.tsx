import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type ColorGrade,
  type SaveColorGrades,
  idSchema,
  maxColorGradeLayers,
  neutralColorGrade,
} from '@video/contracts';
import { Alert, Button, Empty, Progress, Select, Space, Spin, Typography } from 'antd';
import { useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router';

import { errorMessage } from '../../api/errors.js';
import { getRender, getVersion } from '../../api/modules/editor.js';
import {
  getGrades,
  gradePreview,
  listLuts,
  saveGrades,
  submitGradePreview,
} from '../../api/modules/grading.js';
import { useSession } from '../../auth/session.js';
import { ColorWheel } from './ColorWheel.js';
import './grading.css';

const sliders = [
  ['曝光', 'exposure', -3, 3],
  ['对比度', 'contrast', -1, 1],
  ['饱和度', 'saturation', 0, 3],
  ['亮度', 'brightness', -1, 1],
  ['色温', 'temperature', -1, 1],
  ['色调', 'tint', -1, 1],
] as const;
const wheels = [
  ['阴影', 'shadows'],
  ['中间调', 'midtones'],
  ['高光', 'highlights'],
] as const;

function useRenderJob(id: string, jobId: string) {
  return useQuery({
    queryKey: ['grading-render', id, jobId],
    queryFn: () => getRender(id, jobId),
    enabled: !!jobId,
    refetchInterval: ({ state }) =>
      state.data?.status === 'SUCCEEDED' || state.data?.status === 'FAILED' ? false : 1200,
  });
}

export function Grading() {
  const params = useParams();
  const id = idSchema.safeParse(params.vid).data ?? '';
  const projectId = idSchema.safeParse(params.id).data ?? '';
  if (!id || !projectId) return <Alert type="error" message="版本不存在" />;
  return <GradingWorkbench key={id} id={id} projectId={projectId} />;
}

function GradingWorkbench({ id, projectId }: { id: string; projectId: string }) {
  const cache = useQueryClient();
  const canPreview = useSession()?.user.permissions.includes('grade:preview');
  const [clipRef, setClipRef] = useState<string | null>(null);
  const [index, setIndex] = useState(0);
  const [keyword, setKeyword] = useState('');
  const [draft, setDraft] = useState<SaveColorGrades | null>(null);
  const [gradedId, setGradedId] = useState('');
  const [referenceId, setReferenceId] = useState('');
  const gradedVideo = useRef<HTMLVideoElement>(null);
  const referenceVideo = useRef<HTMLVideoElement>(null);
  const version = useQuery({ queryKey: ['grading-version', id], queryFn: () => getVersion(id) });
  const grades = useQuery({ queryKey: ['grades', id], queryFn: () => getGrades(id) });
  const preview = useQuery({ queryKey: ['grade-preview', id], queryFn: () => gradePreview(id) });
  const luts = useQuery({
    queryKey: ['luts', keyword],
    queryFn: ({ signal }) => listLuts(keyword, signal),
  });
  const gradedJob = useRenderJob(id, gradedId);
  const referenceJob = useRenderJob(id, referenceId);
  const gradedStatus = gradedJob.data?.status;
  useEffect(() => {
    if (gradedStatus === 'SUCCEEDED')
      void cache.invalidateQueries({ queryKey: ['grade-preview', id] });
  }, [cache, gradedStatus, id]);
  const save = useMutation({
    mutationFn: (value: NonNullable<typeof draft>) => saveGrades(id, value),
    onSuccess: (result) => {
      cache.setQueryData(['grades', id], result);
      setDraft(null);
      void cache.invalidateQueries({ queryKey: ['grade-preview', id] });
    },
  });
  const submit = useMutation({
    mutationFn: (reference: boolean) => submitGradePreview(id, reference),
    onSuccess: (job, reference) => {
      cache.setQueryData(['grading-render', id, job.id], job);
      if (reference) setReferenceId(job.id);
      else setGradedId(job.id);
    },
  });
  const data = draft ?? grades.data;
  const selected = (data?.grades ?? [])
    .filter((grade) => (grade.clipRef ?? null) === clipRef)
    .sort((left, right) => left.order - right.order);
  const current = selected[index];
  const update = (layers: ColorGrade[]) => {
    if (!data) return;
    setDraft({
      updatedAt: data.updatedAt,
      grades: [
        ...data.grades.filter((grade) => (grade.clipRef ?? null) !== clipRef),
        ...layers.map((grade, order) => ({ ...grade, order })),
      ],
    });
  };
  const change = (values: Partial<ColorGrade>) => {
    if (!current) return;
    update(
      selected.map((grade, position) => (position === index ? { ...grade, ...values } : grade)),
    );
  };
  const move = (destination: number) => {
    if (!current || destination < 0 || destination >= selected.length) return;
    const next = selected.filter((_, position) => position !== index);
    next.splice(destination, 0, current);
    update(next);
    setIndex(destination);
  };
  const clipNames =
    version.data?.timeline.tracks.flatMap((track) =>
      track.type === 'video'
        ? track.clips.map((clip) => ({
            value: clip.ref,
            label: `视频轨 ${track.order + 1} · ${clip.ref} · ${(clip.timelineStartMs / 1000).toFixed(2)} s`,
          }))
        : [],
    ) ?? [];
  const locked =
    !!version.data?.lockedAt ||
    version.data?.status !== 'IN_PROGRESS' ||
    ['INTERNAL_REVIEW', 'APPROVING'].includes(version.data.productionStage);
  const pending = (status?: string) => status === 'QUEUED' || status === 'RUNNING';
  const error =
    version.error ??
    grades.error ??
    preview.error ??
    save.error ??
    submit.error ??
    gradedJob.error ??
    referenceJob.error;
  if (version.data && version.data.projectId !== projectId)
    return <Alert type="error" message="版本不存在" />;

  function synchronize(play = false) {
    const primary = gradedVideo.current;
    const reference = referenceVideo.current;
    if (!primary || !reference || !Number.isFinite(reference.duration)) return;
    if (Math.abs(reference.currentTime - primary.currentTime) > 0.12)
      reference.currentTime = Math.min(primary.currentTime, reference.duration);
    if (play) void reference.play().catch(() => undefined);
  }

  return (
    <section className="grading">
      <Link to={`/projects/${projectId}/versions`}>返回项目版本</Link>
      <Typography.Title level={2}>调色工作台</Typography.Title>
      {error && <Alert type="error" message={errorMessage(error)} />}
      {(draft || preview.data?.gradeDirty) && (
        <Alert type="warning" message={draft ? '有未保存的调色参数' : '调色已修改，预览未更新'} />
      )}
      {locked && version.data && (
        <Alert type="info" message="版本已锁定或不在制作中，调色参数为只读" />
      )}
      <Space wrap>
        <Button
          disabled={
            !canPreview ||
            submit.isPending ||
            !version.data?.timeline.durationMs ||
            pending(referenceJob.data?.status)
          }
          loading={submit.isPending && submit.variables === true}
          onClick={() => submit.mutate(true)}
        >
          生成未调色对照
        </Button>
        <Button
          type="primary"
          disabled={
            !canPreview ||
            submit.isPending ||
            !!draft ||
            !version.data?.timeline.durationMs ||
            pending(gradedStatus)
          }
          loading={submit.isPending && submit.variables === false}
          onClick={() => submit.mutate(false)}
        >
          生成带调色预览
        </Button>
      </Space>
      <div className="grade-comparison">
        <div>
          <Typography.Title level={5}>未调色对照</Typography.Title>
          {pending(referenceJob.data?.status) && (
            <Progress percent={referenceJob.data?.progress ?? 0} />
          )}
          {referenceJob.data?.errorMessage && (
            <Alert
              type={referenceJob.data.status === 'FAILED' ? 'error' : 'info'}
              message={referenceJob.data.errorMessage}
            />
          )}
          {referenceJob.data?.url ? (
            <video
              aria-label="未调色对照"
              ref={referenceVideo}
              src={referenceJob.data.url}
              muted={!!preview.data?.url}
              controls={!preview.data?.url}
              preload="metadata"
              playsInline
            />
          ) : (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="尚无未调色对照" />
          )}
        </div>
        <div>
          <Typography.Title level={5}>带调色预览</Typography.Title>
          {pending(gradedStatus) && <Progress percent={gradedJob.data?.progress ?? 0} />}
          {gradedJob.data?.errorMessage && (
            <Alert
              type={gradedStatus === 'FAILED' ? 'error' : 'info'}
              message={gradedJob.data.errorMessage}
            />
          )}
          {preview.data?.url ? (
            <video
              aria-label="带调色预览"
              ref={gradedVideo}
              src={preview.data.url}
              controls
              playsInline
              preload="metadata"
              onPlay={() => synchronize(true)}
              onPause={() => referenceVideo.current?.pause()}
              onSeeked={() => synchronize()}
              onTimeUpdate={() => synchronize()}
            />
          ) : (
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="尚无带调色预览" />
          )}
        </div>
      </div>
      {version.isPending || grades.isPending ? (
        <Spin />
      ) : (
        data &&
        version.data && (
          <div className="grade-workspace">
            <aside aria-label="调色作用范围">
              <Typography.Title level={5}>调色范围</Typography.Title>
              <Button
                block
                type={clipRef === null ? 'primary' : 'default'}
                onClick={() => {
                  setClipRef(null);
                  setIndex(0);
                }}
              >
                全局
              </Button>
              {clipNames.map((clip) => (
                <Button
                  block
                  key={clip.value}
                  title={clip.label}
                  type={clipRef === clip.value ? 'primary' : 'default'}
                  onClick={() => {
                    setClipRef(clip.value);
                    setIndex(0);
                  }}
                >
                  {clip.label}
                </Button>
              ))}
            </aside>
            <div>
              <Space wrap>
                <Button
                  disabled={locked || save.isPending || data.grades.length >= maxColorGradeLayers}
                  onClick={() => {
                    update([
                      ...selected,
                      {
                        ...neutralColorGrade,
                        clipRef,
                        scope: clipRef === null ? 'GLOBAL' : 'CLIP',
                      },
                    ]);
                    setIndex(selected.length);
                  }}
                >
                  新增调色层
                </Button>
                <Button
                  disabled={!draft || locked}
                  loading={save.isPending}
                  onClick={() => {
                    if (draft) save.mutate(draft);
                  }}
                >
                  保存调色
                </Button>
                {draft && (
                  <Button
                    disabled={save.isPending}
                    onClick={() => {
                      setDraft(null);
                      setIndex(0);
                      save.reset();
                      void grades.refetch();
                      void version.refetch();
                      void preview.refetch();
                    }}
                  >
                    放弃修改并重载
                  </Button>
                )}
              </Space>
              {selected.length ? (
                <>
                  <Space className="grade-layer-controls" wrap>
                    <Select
                      aria-label="选择调色层"
                      value={index}
                      options={selected.map((_, value) => ({
                        value,
                        label: `调色层 ${value + 1}`,
                      }))}
                      onChange={setIndex}
                    />
                    <Button
                      disabled={locked || save.isPending || index === 0}
                      onClick={() => move(index - 1)}
                    >
                      上移
                    </Button>
                    <Button
                      disabled={locked || save.isPending || index + 1 >= selected.length}
                      onClick={() => move(index + 1)}
                    >
                      下移
                    </Button>
                    <Button
                      disabled={locked || save.isPending}
                      danger
                      onClick={() => {
                        update(selected.filter((_, position) => position !== index));
                        setIndex(Math.max(0, index - 1));
                      }}
                    >
                      删除层
                    </Button>
                  </Space>
                  {current && (
                    <>
                      <fieldset className="grade-sliders" disabled={locked || save.isPending}>
                        <legend>基础调整</legend>
                        {sliders.map(([label, key, min, max]) => (
                          <label key={key}>
                            {label}
                            <input
                              type="range"
                              min={min}
                              max={max}
                              step={0.01}
                              value={current[key]}
                              onChange={(event) => change({ [key]: event.target.valueAsNumber })}
                            />
                            <output>{current[key]}</output>
                          </label>
                        ))}
                      </fieldset>
                      <div className="grade-wheels">
                        {wheels.map(([title, key]) => (
                          <ColorWheel
                            key={key}
                            title={title}
                            value={current[key]}
                            disabled={locked || save.isPending}
                            onChange={(value) => change({ [key]: value })}
                          />
                        ))}
                      </div>
                      <fieldset className="grade-sliders" disabled={locked || save.isPending}>
                        <legend>三维 LUT</legend>
                        {luts.error && <Alert type="error" message={errorMessage(luts.error)} />}
                        <Select
                          aria-label="LUT 素材"
                          placeholder="搜索可用的 .cube LUT"
                          className="grade-lut-select"
                          disabled={locked || save.isPending}
                          allowClear
                          showSearch
                          filterOption={false}
                          onSearch={setKeyword}
                          loading={luts.isFetching}
                          value={current.lutAssetId ?? undefined}
                          options={
                            luts.data?.map((row) => ({ value: row.id, label: row.name })) ?? []
                          }
                          onChange={(value: string | undefined) =>
                            change({ lutAssetId: value ?? null })
                          }
                        />
                        <label>
                          LUT 强度
                          <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.01}
                            disabled={!current.lutAssetId}
                            value={current.lutIntensity}
                            onChange={(event) =>
                              change({ lutIntensity: event.target.valueAsNumber })
                            }
                          />
                          <output>{Math.round(current.lutIntensity * 100)}%</output>
                        </label>
                        <Link to="/assets">打开素材库</Link>
                      </fieldset>
                    </>
                  )}
                </>
              ) : (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="此范围暂无调色层" />
              )}
            </div>
          </div>
        )
      )}
    </section>
  );
}

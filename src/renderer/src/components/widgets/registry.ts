export type HomeWidgetId = 'skin-cape' | 'active-instance' | 'onboarding' | 'community-status'

export interface HomeWidgetDefinition {
  id: HomeWidgetId
  title: string
  description: string
  column: 'left' | 'right'
  removable: boolean
}

export const HOME_WIDGET_REGISTRY: readonly HomeWidgetDefinition[] = [
  {
    id: 'skin-cape',
    title: '玩家皮肤与披风',
    description: '3D 角色舞台，支持拖拽旋转查看皮肤与披风',
    column: 'left',
    removable: false
  },
  {
    id: 'active-instance',
    title: '当前实例',
    description: '显示默认启动实例状态与快速配置入口',
    column: 'right',
    removable: false
  },
  {
    id: 'onboarding',
    title: '首启入服清单',
    description: '跟踪 Java、皮肤站注册、账号登录与整合包状态',
    column: 'right',
    removable: true
  },
  {
    id: 'community-status',
    title: '社团服务器与动态',
    description: '一键复制预置服务器地址与查看运行状态',
    column: 'right',
    removable: true
  }
] as const

import type { OnboardingStatus, OnboardingStepStatus, SessionSummary } from '../shared/dto'

export interface OnboardingInput {
  javaCompatible: boolean
  session: SessionSummary
  hasPlayableInstance: boolean
  registrationConfirmed: boolean
}

export function deriveOnboardingStatus(input: OnboardingInput): OnboardingStatus {
  const java: OnboardingStepStatus = input.javaCompatible
    ? { id: 'java', label: '安装兼容的 Java', status: 'complete' }
    : { id: 'java', label: '安装兼容的 Java', status: 'pending', action: 'install-java' }

  const registration: OnboardingStepStatus = input.registrationConfirmed
    ? { id: 'registration', label: '注册社团账号', status: 'complete' }
    : {
        id: 'registration',
        label: '注册社团账号',
        status: 'manual-confirm',
        action: 'open-skin-site'
      }

  const loginComplete = input.session.valid && Boolean(input.session.selectedProfileId)
  const login: OnboardingStepStatus = loginComplete
    ? { id: 'login', label: '登录并选择角色', status: 'complete' }
    : { id: 'login', label: '登录并选择角色', status: 'pending', action: 'login' }

  const instance: OnboardingStepStatus = input.hasPlayableInstance
    ? { id: 'instance', label: '安装或导入整合包', status: 'complete' }
    : { id: 'instance', label: '安装或导入整合包', status: 'pending', action: 'install-featured' }

  const steps = [java, registration, login, instance]
  return {
    steps,
    completed: steps.filter((step) => step.status === 'complete').length,
    total: steps.length
  }
}

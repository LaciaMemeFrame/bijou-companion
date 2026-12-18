import type { ButtonHTMLAttributes, JSX, ReactNode } from 'react'

export function Card(props: {
  title?: ReactNode
  subtitle?: ReactNode
  actions?: ReactNode
  children: ReactNode
  className?: string
  tone?: 'default' | 'warn' | 'ok' | 'error'
}): JSX.Element {
  const toneClass = props.tone && props.tone !== 'default' ? ` tone-${props.tone}` : ''
  return (
    <section className={`card${toneClass}${props.className ? ' ' + props.className : ''}`}>
      {(props.title || props.actions) && (
        <header className="card-head">
          <div>
            {props.title && <h3>{props.title}</h3>}
            {props.subtitle && <p className="card-sub">{props.subtitle}</p>}
          </div>
          {props.actions && <div className="card-actions">{props.actions}</div>}
        </header>
      )}
      <div className="card-body">{props.children}</div>
    </section>
  )
}

export function Toggle(props: {
  checked: boolean
  onChange: (value: boolean) => void
  label: ReactNode
  hint?: ReactNode
  disabled?: boolean
}): JSX.Element {
  return (
    <label className={`toggle-row${props.disabled ? ' disabled' : ''}`}>
      <span className="toggle-text">
        <span className="toggle-label">{props.label}</span>
        {props.hint && <span className="toggle-hint">{props.hint}</span>}
      </span>
      <input
        type="checkbox"
        className="toggle-input"
        checked={props.checked}
        disabled={props.disabled}
        onChange={(e) => props.onChange(e.target.checked)}
      />
      <span className="toggle-track" aria-hidden="true">
        <span className="toggle-thumb" />
      </span>
    </label>
  )
}

export function Field(props: { label: ReactNode; hint?: ReactNode; children: ReactNode; className?: string }): JSX.Element {
  return (
    <label className={`field${props.className ? ' ' + props.className : ''}`}>
      <span className="field-label">{props.label}</span>
      {props.children}
      {props.hint && <span className="field-hint">{props.hint}</span>}
    </label>
  )
}

export function Badge(props: { tone?: 'muted' | 'ok' | 'warn' | 'error' | 'accent'; children: ReactNode }): JSX.Element {
  return <span className={`badge badge-${props.tone || 'muted'}`}>{props.children}</span>
}

export function Button(props: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger'; small?: boolean }): JSX.Element {
  const { variant = 'secondary', small, className, children, ...rest } = props
  return (
    <button type="button" {...rest} className={`btn btn-${variant}${small ? ' btn-sm' : ''}${className ? ' ' + className : ''}`}>
      {children}
    </button>
  )
}

export function Divider(): JSX.Element {
  return <hr className="divider" />
}

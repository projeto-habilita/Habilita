import './ErrorState.css'

type ErrorStateProps = {
  title?: string
  headingLevel?: 3 | 4
  message: string
  onRetry: () => void
  retryLabel: string
  retryFocusId: string
}

export function ErrorState({
  title = 'Não foi possível carregar os dados',
  headingLevel = 3,
  message,
  onRetry,
  retryLabel,
  retryFocusId,
}: ErrorStateProps) {
  const Heading = headingLevel === 3 ? 'h3' : 'h4'
  return (
    <div className="error-state">
      <span className="error-state__icon" aria-hidden="true">
        !
      </span>

      <div className="error-state__content">
        <Heading className="error-state__title">{title}</Heading>
        <p role="alert">{message}</p>
        <button
          type="button"
          className="error-state__button"
          aria-label={retryLabel}
          onClick={() => {
            document.getElementById(retryFocusId)?.focus()
            onRetry()
          }}
        >
          Tentar novamente
        </button>
      </div>
    </div>
  )
}

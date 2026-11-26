-- ============================================================================
-- Clínica Escola UNINASSAU — Migration 002: Clínicas (aprovação) e Requisições
-- Rode no SQL Editor do Supabase DEPOIS da 001_initial_schema.sql.
-- É segura para rodar mais de uma vez.
-- ============================================================================

-- ---------- CLÍNICAS: fluxo Pendente -> Aprovada / Suspensa ------------------
ALTER TABLE public.clinics
    ADD COLUMN IF NOT EXISTS approved_at  TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS approved_by  BIGINT REFERENCES public.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS requested_by BIGINT REFERENCES public.users(id) ON DELETE SET NULL;

-- Clínicas que já existiam ("Parceiro Credenciado") passam a ser "Aprovada".
UPDATE public.clinics
   SET status = 'Aprovada',
       approved_at = COALESCE(approved_at, created_at)
 WHERE status NOT IN ('Pendente', 'Aprovada', 'Suspensa');

ALTER TABLE public.clinics DROP CONSTRAINT IF EXISTS clinics_status_check;
ALTER TABLE public.clinics
    ADD CONSTRAINT clinics_status_check CHECK (status IN ('Pendente', 'Aprovada', 'Suspensa'));
ALTER TABLE public.clinics ALTER COLUMN status SET DEFAULT 'Pendente';

-- ---------- REQUISIÇÕES DE DOADOR (tabela clinic_contacts) -------------------
ALTER TABLE public.clinic_contacts
    ADD COLUMN IF NOT EXISTS clinic_id  BIGINT REFERENCES public.clinics(id) ON DELETE CASCADE,
    ADD COLUMN IF NOT EXISTS animal_id  BIGINT REFERENCES public.animals(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS response   TEXT,
    ADD COLUMN IF NOT EXISTS handled_by BIGINT REFERENCES public.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS handled_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Liga requisições antigas à clínica pelo nome (quando o nome é único).
UPDATE public.clinic_contacts cc
   SET clinic_id = c.id
  FROM public.clinics c
 WHERE cc.clinic_id IS NULL
   AND lower(c.name) = lower(cc.clinic_name)
   AND (SELECT count(*) FROM public.clinics x WHERE lower(x.name) = lower(cc.clinic_name)) = 1;

UPDATE public.clinic_contacts
   SET status = 'Pendente'
 WHERE status NOT IN ('Pendente', 'Em Análise', 'Aprovada', 'Recusada', 'Concluída');

ALTER TABLE public.clinic_contacts DROP CONSTRAINT IF EXISTS clinic_contacts_status_check;
ALTER TABLE public.clinic_contacts
    ADD CONSTRAINT clinic_contacts_status_check
    CHECK (status IN ('Pendente', 'Em Análise', 'Aprovada', 'Recusada', 'Concluída'));
ALTER TABLE public.clinic_contacts ALTER COLUMN status SET DEFAULT 'Pendente';

CREATE INDEX IF NOT EXISTS idx_clinic_contacts_clinic_id ON public.clinic_contacts (clinic_id);

DROP TRIGGER IF EXISTS trg_clinic_contacts_updated_at ON public.clinic_contacts;
CREATE TRIGGER trg_clinic_contacts_updated_at
    BEFORE UPDATE ON public.clinic_contacts
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

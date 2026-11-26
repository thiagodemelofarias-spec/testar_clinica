const express = require('express');
const store = require('../services/store');
const { optionalAuth, requireAuth, requireRole } = require('../middleware/auth');
const {
  CLINIC_STATUSES,
  normalizeClinicStatus,
  isApproved,
  isValidCnpj
} = require('../services/clinicRules');

const router = express.Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function clean(value) {
  return String(value || '').trim();
}

function toClinicDto(row, { admin = false } = {}) {
  const dto = {
    id: row.id,
    name: row.name,
    cnpj: row.cnpj || '',
    crmv: row.crmv || '',
    email: row.email,
    phone: row.phone || '',
    address: row.address || '',
    status: normalizeClinicStatus(row.status)
  };
  if (admin) {
    dto.approvedAt = row.approved_at || null;
    dto.approvedBy = row.approved_by || null;
    dto.requestedBy = row.requested_by || null;
    dto.createdAt = row.created_at || null;
  }
  return dto;
}

// GET /api/clinics
// Público: só clínicas aprovadas. Admin: todas (filtre com ?status=Pendente).
router.get('/', optionalAuth, async (req, res, next) => {
  try {
    const rows = await store.list('clinics', { orderBy: 'id', ascending: true });
    const isAdmin = Boolean(req.user && req.user.role === 'admin');

    let items = rows.map((r) => toClinicDto(r, { admin: isAdmin }));

    if (isAdmin) {
      const wanted = clean(req.query.status);
      if (wanted) {
        if (!CLINIC_STATUSES.includes(wanted)) {
          return res.status(400).json({
            error: `Status inválido. Use: ${CLINIC_STATUSES.join(', ')}.`
          });
        }
        items = items.filter((c) => c.status === wanted);
      }
    } else {
      items = items.filter((c) => c.status === 'Aprovada');
    }

    return res.json({ clinics: items });
  } catch (err) {
    next(err);
  }
});

// POST /api/clinics
// - admin: cadastra a clínica já aprovada.
// - tutor (já logado): pede o cadastro de uma clínica; ela nasce "Pendente".
//   (O cadastro de quem cria conta nova como clínica é POST /api/auth/signup.)
router.post('/', requireAuth, requireRole('admin', 'tutor'), async (req, res, next) => {
  try {
    const { name, cnpj, crmv, email, phone, address } = req.body || {};
    const cleanName = clean(name);
    const cleanEmail = clean(email).toLowerCase();
    const cleanCnpj = clean(cnpj);

    if (!cleanName || !cleanEmail) {
      return res.status(400).json({ error: 'Nome e e-mail da clínica são obrigatórios.' });
    }
    if (!EMAIL_RE.test(cleanEmail)) {
      return res.status(400).json({ error: 'E-mail da clínica inválido.' });
    }
    if (!isValidCnpj(cleanCnpj)) {
      return res.status(400).json({ error: 'CNPJ inválido. Confira os 14 dígitos.' });
    }

    const existing = await store.findByField('clinics', 'email', cleanEmail);
    if (existing) {
      return res.status(409).json({ error: 'Já existe uma clínica cadastrada com este e-mail.' });
    }

    const isAdmin = req.user.role === 'admin';

    if (!isAdmin) {
      const all = await store.list('clinics');
      const alreadyPending = all.some(
        (c) =>
          Number(c.requested_by) === Number(req.user.id) &&
          normalizeClinicStatus(c.status) === 'Pendente'
      );
      if (alreadyPending) {
        return res.status(409).json({
          error: 'Você já tem um pedido de cadastro de clínica aguardando aprovação.'
        });
      }
    }

    const payload = {
      name: cleanName,
      cnpj: cleanCnpj,
      crmv: clean(crmv) || null,
      email: cleanEmail,
      phone: clean(phone) || null,
      address: clean(address) || null,
      status: isAdmin ? 'Aprovada' : 'Pendente',
      requested_by: isAdmin ? null : req.user.id,
      approved_by: isAdmin ? req.user.id : null,
      approved_at: isAdmin ? new Date().toISOString() : null
    };

    const created = await store.insert('clinics', payload);

    return res.status(201).json({
      clinic: toClinicDto(created, { admin: isAdmin }),
      message: isAdmin
        ? 'Clínica parceira cadastrada com sucesso!'
        : 'Pedido de cadastro enviado. Aguarde a aprovação da Coordenação.'
    });
  } catch (err) {
    next(err);
  }
});

// PATCH /api/clinics/:id  (admin) — aprova, suspende ou volta para pendente.
// Body: { "status": "Aprovada" | "Suspensa" | "Pendente" }
router.patch('/:id', requireAuth, requireRole('admin'), async (req, res, next) => {
  try {
    const status = clean(req.body && req.body.status);
    if (!CLINIC_STATUSES.includes(status)) {
      return res.status(400).json({
        error: `Status inválido. Use: ${CLINIC_STATUSES.join(', ')}.`
      });
    }

    const existing = await store.getById('clinics', req.params.id);
    if (!existing) {
      return res.status(404).json({ error: 'Clínica parceira não encontrada.' });
    }

    const changes = { status };
    if (status === 'Aprovada') {
      changes.approved_by = req.user.id;
      changes.approved_at = new Date().toISOString();
    }

    const updated = await store.update('clinics', existing.id, changes);

    // Pedido feito por um tutor: ao aprovar, a conta dele vira conta de clínica.
    let promoted = false;
    if (status === 'Aprovada' && existing.requested_by) {
      const requester = await store.getById('users', existing.requested_by);
      if (requester && requester.role === 'tutor') {
        await store.update('users', requester.id, { role: 'clinic', clinic_id: existing.id });
        promoted = true;
      }
    }

    const messages = {
      Aprovada: 'Clínica aprovada com sucesso.',
      Suspensa: 'Clínica suspensa. Ela não consegue mais entrar nem requisitar doadores.',
      Pendente: 'Clínica voltou para análise.'
    };

    return res.json({
      clinic: toClinicDto(updated, { admin: true }),
      promotedRequester: promoted,
      message: messages[status]
    });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/clinics/:id  (admin) — remove a clínica e as requisições dela.
router.delete('/:id', requireAuth, requireRole('admin'), async (req, res, next) => {
  try {
    const clinicId = Number(req.params.id);
    const removed = await store.remove('clinics', clinicId);
    if (!removed) {
      return res.status(404).json({ error: 'Clínica parceira não encontrada.' });
    }

    // No Supabase o ON DELETE CASCADE já apagou; no modo local-json fazemos aqui.
    const leftovers = (await store.list('clinic_contacts')).filter(
      (c) => Number(c.clinic_id) === clinicId
    );
    for (const c of leftovers) {
      await store.remove('clinic_contacts', c.id);
    }

    return res.json({ message: 'Clínica parceira removida com sucesso.' });
  } catch (err) {
    next(err);
  }
});

module.exports = router;

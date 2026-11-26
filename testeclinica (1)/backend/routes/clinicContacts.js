const express = require('express');
const store = require('../services/store');
const { requireAuth, requireRole } = require('../middleware/auth');
const { requireApprovedClinic } = require('../middleware/clinicApproved');
const { isInDirectory, toDirectoryDto } = require('../services/donorDirectory');

const router = express.Router();

const REQUEST_STATUSES = ['Pendente', 'Em Análise', 'Aprovada', 'Recusada', 'Concluída'];

function clean(value) {
  return String(value || '').trim();
}

// A clínica vê a requisição com o animal SEM dados do tutor.
// O admin vê também nome e e-mail do tutor (tutor só aparece quando admin=true).
function toContactDto(row, animalRow, { admin = false } = {}) {
  const dto = {
    id: row.id,
    clinicId: row.clinic_id || null,
    clinicName: row.clinic_name,
    animalId: row.animal_id || null,
    animal: row.animal,
    animalInfo: animalRow && isInDirectory(animalRow) ? toDirectoryDto(animalRow) : null,
    subject: row.subject,
    message: row.message,
    date: row.date,
    status: row.status || 'Pendente',
    response: row.response || '',
    handledAt: row.handled_at || null
  };
  if (admin) {
    dto.handledBy = row.handled_by || null;
    dto.tutor = animalRow
      ? { name: animalRow.owner || '', email: animalRow.owner_email || '' }
      : null;
  }
  return dto;
}

async function animalsById() {
  const rows = await store.list('animals');
  const map = new Map();
  rows.forEach((a) => map.set(Number(a.id), a));
  return map;
}

// Requisições antigas (sem clinic_id) são ligadas à clínica pelo nome.
function belongsToClinic(row, clinic) {
  if (row.clinic_id) return Number(row.clinic_id) === Number(clinic.id);
  return clean(row.clinic_name).toLowerCase() === clean(clinic.name).toLowerCase();
}

// GET /api/clinic-contacts  — clínica: as suas; admin: todas (?status= filtra)
router.get(
  '/',
  requireAuth,
  requireRole('clinic', 'admin'),
  requireApprovedClinic,
  async (req, res, next) => {
    try {
      const isAdmin = req.user.role === 'admin';
      const rows = await store.list('clinic_contacts', { orderBy: 'id', ascending: true });
      const animals = await animalsById();

      let items = rows;
      if (!isAdmin) {
        items = items.filter((r) => belongsToClinic(r, req.clinic));
      }

      const wanted = clean(req.query.status);
      if (wanted) {
        if (!REQUEST_STATUSES.includes(wanted)) {
          return res.status(400).json({
            error: `Status inválido. Use: ${REQUEST_STATUSES.join(', ')}.`
          });
        }
        items = items.filter((r) => (r.status || 'Pendente') === wanted);
      }

      return res.json({
        contacts: items.map((r) => toContactDto(r, animals.get(Number(r.animal_id)), { admin: isAdmin }))
      });
    } catch (err) {
      next(err);
    }
  }
);

// POST /api/clinic-contacts  — clínica aprovada pede doador para um animal
// Body: { animalId, subject, message }  (por compatibilidade, "animal" = nome também funciona)
router.post(
  '/',
  requireAuth,
  requireRole('clinic'),
  requireApprovedClinic,
  async (req, res, next) => {
    try {
      const body = req.body || {};
      const cleanSubject = clean(body.subject);
      const cleanMessage = clean(body.message);

      if (!cleanSubject || !cleanMessage) {
        return res.status(400).json({ error: 'Assunto e mensagem são obrigatórios.' });
      }
      if (cleanSubject.length > 120) {
        return res.status(400).json({ error: 'O assunto pode ter no máximo 120 caracteres.' });
      }
      if (cleanMessage.length > 2000) {
        return res.status(400).json({ error: 'A mensagem pode ter no máximo 2000 caracteres.' });
      }

      let animal = null;
      if (body.animalId !== undefined && body.animalId !== null && body.animalId !== '') {
        animal = await store.getById('animals', body.animalId);
      } else if (clean(body.animal)) {
        const matches = (await store.list('animals')).filter(
          (a) => clean(a.name).toLowerCase() === clean(body.animal).toLowerCase()
        );
        if (matches.length > 1) {
          return res.status(400).json({
            error: 'Há mais de um animal com esse nome. Informe o animalId.'
          });
        }
        animal = matches[0] || null;
      } else {
        return res.status(400).json({ error: 'Informe o animal que deseja requisitar.' });
      }

      if (!animal || !isInDirectory(animal)) {
        return res.status(404).json({
          error: 'Animal não encontrado no diretório de doadores.'
        });
      }

      const created = await store.insert('clinic_contacts', {
        clinic_id: req.clinic.id,
        clinic_name: req.clinic.name,
        animal_id: animal.id,
        animal: animal.name,
        subject: cleanSubject,
        message: cleanMessage,
        date: new Date().toISOString().slice(0, 16).replace('T', ' '),
        status: 'Pendente'
      });

      return res.status(201).json({
        contact: toContactDto(created, animal),
        message: 'Requisição de doador enviada à Coordenação com sucesso!'
      });
    } catch (err) {
      next(err);
    }
  }
);

// PATCH /api/clinic-contacts/:id  (admin) — responde e/ou muda o status
// Body: { "status": "Aprovada", "response": "Texto da resposta" } (ao menos um)
router.patch('/:id', requireAuth, requireRole('admin'), async (req, res, next) => {
  try {
    const body = req.body || {};
    const hasStatus = body.status !== undefined;
    const hasResponse = body.response !== undefined;

    if (!hasStatus && !hasResponse) {
      return res.status(400).json({ error: 'Informe o status e/ou a resposta.' });
    }

    const changes = {};
    if (hasStatus) {
      const status = clean(body.status);
      if (!REQUEST_STATUSES.includes(status)) {
        return res.status(400).json({
          error: `Status inválido. Use: ${REQUEST_STATUSES.join(', ')}.`
        });
      }
      changes.status = status;
    }
    if (hasResponse) {
      const response = clean(body.response);
      if (response.length > 2000) {
        return res.status(400).json({ error: 'A resposta pode ter no máximo 2000 caracteres.' });
      }
      changes.response = response || null;
    }

    const existing = await store.getById('clinic_contacts', req.params.id);
    if (!existing) {
      return res.status(404).json({ error: 'Requisição não encontrada.' });
    }

    // Quem respondeu é sempre o admin logado (nunca vem do corpo da requisição).
    changes.handled_by = req.user.id;
    changes.handled_at = new Date().toISOString();

    const updated = await store.update('clinic_contacts', existing.id, changes);
    const animal = updated.animal_id ? await store.getById('animals', updated.animal_id) : null;

    return res.json({
      contact: toContactDto(updated, animal, { admin: true }),
      message: 'Requisição atualizada com sucesso.'
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;

/* Módulo de clínicas parceiras via API + Supabase.
   Visitante/tutor/clínica veem só as aprovadas; a Coordenação vê todas e
   aprova, suspende ou exclui. */

function clinicStatusBadge(status) {
    const s = status || 'Aprovada';
    const kind = s === 'Aprovada' ? 'badge--ok' : (s === 'Suspensa' ? 'badge--bad' : 'badge--warn');
    return `<span class="badge ${kind}">${escapeHtml(s)}</span>`;
}

function clinicAdminActions(clinic) {
    const id = Number(clinic.id);
    const status = clinic.status || 'Aprovada';
    const buttons = [];

    if (status === 'Pendente') {
        buttons.push(`<button onclick="setClinicStatus(${id}, 'Aprovada')" class="btn btn--ok btn--sm">${icon('check')} Aprovar</button>`);
        buttons.push(`<button onclick="setClinicStatus(${id}, 'Suspensa')" class="btn btn--soft btn--sm">Recusar</button>`);
    } else if (status === 'Aprovada') {
        buttons.push(`<button onclick="setClinicStatus(${id}, 'Suspensa')" class="btn btn--soft btn--sm">Suspender</button>`);
    } else {
        buttons.push(`<button onclick="setClinicStatus(${id}, 'Aprovada')" class="btn btn--ok btn--sm">Reativar</button>`);
    }

    buttons.push(`<button onclick="deleteClinic(${id})" class="btn btn--danger-soft btn--sm">${icon('trash-2')} Excluir</button>`);
    return buttons.join(' ');
}

function renderClinics() {
    const grid = document.getElementById('clinics-grid');
    if (!grid) return;
    grid.innerHTML = '';

    let listToRender = clinicsData;

    if (currentUser && currentUser.role === 'clinic') {
        listToRender = clinicsData.filter(c =>
            (currentUser.clinicId && Number(c.id) === Number(currentUser.clinicId)) ||
            (c.email && currentUser.email && c.email.toLowerCase() === currentUser.email.toLowerCase())
        );

        if (listToRender.length === 0) {
            listToRender = [{
                id: currentUser.clinicId || 0,
                name: currentUser.name,
                email: currentUser.email,
                status: 'Aprovada'
            }];
        }
    }

    if (listToRender.length === 0) {
        grid.innerHTML = `<div class="empty-state"><span class="empty-state__icon">${icon('building-2')}</span><p>Nenhuma clínica parceira cadastrada no momento.</p></div>`;
        return;
    }

    const isAdmin = currentUser && currentUser.role === 'admin';

    listToRender.forEach(clinic => {
        const card = document.createElement('article');
        card.className = 'clinic-card';
        card.innerHTML = `
            <div>
                <div class="clinic-card__top">
                    <span class="chip">Campina Grande - PB</span>
                    ${clinicStatusBadge(clinic.status)}
                </div>
                <h3>${escapeHtml(clinic.name)}</h3>
                <p class="clinic-card__desc">Parceiro credenciado com requisições e transferências integradas.</p>
                <ul class="facts">
                    <li>${icon('id-card')}<span>${escapeHtml(clinic.crmv || 'CRMV-PB')} · CNPJ: ${escapeHtml(clinic.cnpj || 'Cadastrado')}</span></li>
                    <li>${icon('map-pin')}<span>${escapeHtml(clinic.address || 'Campina Grande - PB')}</span></li>
                    <li>${icon('phone')}<span>${escapeHtml(clinic.phone || '(83) 3300-0000')}</span></li>
                    <li>${icon('mail')}<span>${escapeHtml(clinic.email)}</span></li>
                </ul>
            </div>
            ${isAdmin ? `
                <div class="clinic-card__foot">
                    ${clinicAdminActions(clinic)}
                </div>
            ` : ''}
        `;
        grid.appendChild(card);
    });
}

async function setClinicStatus(id, status) {
    try {
        const res = await API.updateClinic(id, { status });
        showToast(res.message || 'Status da clínica atualizado.');
        await syncAllDataFromServer();
    } catch (err) {
        showToast(err.message || 'Erro ao atualizar a clínica.');
    }
}

async function deleteClinic(id) {
    try {
        const res = await API.deleteClinic(id);
        showToast(res.message || 'Clínica parceira removida com sucesso.');
        await syncAllDataFromServer();
    } catch (err) {
        showToast(err.message || 'Erro ao remover clínica parceira.');
    }
}

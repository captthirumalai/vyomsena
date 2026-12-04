rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {

    // ══════════════════════════════════════════════
    // Helper functions
    // ══════════════════════════════════════════════

    function isOwner(doc) {
      return request.auth != null && request.auth.uid == doc.userId;
    }

    function isLinkedOperator(docOwnerId) {
      return request.auth != null
        && exists(/databases/$(database)/documents/users/$(docOwnerId))
        && request.auth.uid == get(/databases/$(database)/documents/users/$(docOwnerId)).data.linkedOperator;
    }

    function isOperatorTrainingOwner(record) {
      return request.auth != null && request.auth.uid == record.operatorId;
    }

    // Webapp admins can manage crew data only within their server-assigned company.
    function isCompanyAdmin(companyId) {
      return request.auth != null
        && exists(/databases/$(database)/documents/admin_users/$(request.auth.uid))
        && get(/databases/$(database)/documents/admin_users/$(request.auth.uid)).data.companyId == companyId
        && get(/databases/$(database)/documents/admin_users/$(request.auth.uid)).data.get('role', '') in ['ADMIN', 'OWNER']
        && get(/databases/$(database)/documents/admin_users/$(request.auth.uid)).data.get('status', 'ACTIVE') == 'ACTIVE';
    }

    function canManageCrewProfileById(crewProfileId) {
      return request.auth != null
        && exists(/databases/$(database)/documents/crew_profiles/$(crewProfileId))
        && (
          request.auth.uid == get(/databases/$(database)/documents/crew_profiles/$(crewProfileId)).data.operatorId ||
          isCompanyAdmin(get(/databases/$(database)/documents/crew_profiles/$(crewProfileId)).data.operatorId)
        );
    }

    function isCrewProfileLinkedPilot(crewProfileId) {
      return request.auth != null
        && exists(/databases/$(database)/documents/crew_profiles/$(crewProfileId))
        && request.auth.uid == get(/databases/$(database)/documents/crew_profiles/$(crewProfileId)).data.pilotUid;
    }

    // A real account (company_accounts/{uid}) that belongs to the given company.
    function isCompanyAccountMember(companyId) {
      return request.auth != null
        && exists(/databases/$(database)/documents/company_accounts/$(request.auth.uid))
        && get(/databases/$(database)/documents/company_accounts/$(request.auth.uid)).data.companyId == companyId;
    }

    // Android device linked to a company via an anonymous company session
    // (company_members/{uid} is written when an invite is redeemed).
    function isCompanyMember(companyId) {
      return request.auth != null
        && exists(/databases/$(database)/documents/company_members/$(request.auth.uid))
        && get(/databases/$(database)/documents/company_members/$(request.auth.uid)).data.companyId == companyId;
    }

    // Company Home custom-token session issued after Company User ID/passcode
    // verification. Module access is carried in signed token claims.
    function hasCompanyModulePermission(companyId, module, permission) {
      return request.auth != null
        && request.auth.token.home == 'company'
        && request.auth.token.companyId == companyId
        && request.auth.token.permissions is map
        && request.auth.token.permissions.modules is map
        && request.auth.token.permissions.modules.get(module, {}).get(permission, false) == true;
    }

    // user_documents keeps at most 3 uploaded files (attachments, newest first).
    // Records written by clients that never send the field stay unaffected.
    function hasValidAttachments(doc) {
      return !('attachments' in doc)
        || (doc.attachments is list && doc.attachments.size() <= 3);
    }

    // ══════════════════════════════════════════════
    // USERS COLLECTION
    // ══════════════════════════════════════════════
    match /users/{userId} {
      allow read: if request.auth != null;
      allow create: if request.auth != null && request.auth.uid == userId;
      allow delete: if false;
      allow update: if request.auth != null && (
        (
          request.auth.uid == userId &&
          request.resource.data.get('role', null) == resource.data.get('role', null) &&
          request.resource.data.get('linkedOperator', null) == resource.data.get('linkedOperator', null)
        ) ||
        (
          resource.data.linkedOperator == request.auth.uid &&
          request.resource.data.get('role', null) == resource.data.get('role', null)
        )
      );
    }

    // TRAINING CENTERS (Android path - unchanged behavior)
    match /training_centers/{userId} {
      allow read, create, update: if request.auth != null && request.auth.uid == userId;
    }

    // TRAINING OFFERINGS (Android path - unchanged behavior)
    match /training_offerings/{offeringId} {
      allow read: if request.auth != null;
      allow create: if request.auth != null && request.auth.uid == request.resource.data.trainingCenterId;
      allow update, delete: if request.auth != null && request.auth.uid == resource.data.trainingCenterId;
    }

    // TRAINING BOOKINGS (Android path - unchanged behavior)
    match /training_bookings/{bookingId} {
      allow read: if request.auth != null && (
        request.auth.uid == resource.data.userId ||
        request.auth.uid == resource.data.trainingCenterId ||
        isLinkedOperator(resource.data.userId)
      );
      allow create: if request.auth != null
        && request.auth.uid == request.resource.data.userId
        && request.resource.data.userId != request.resource.data.trainingCenterId;
      allow update: if request.auth != null && request.auth.uid == resource.data.trainingCenterId;
      allow delete: if false;
    }

    // OPERATOR TRAINING RECORDS (Web-only additive path)
    match /operator_training_records/{recordId} {
      allow read: if request.auth != null && (
        isOperatorTrainingOwner(resource.data) ||
        isCompanyAdmin(resource.data.operatorId) ||
        isCrewProfileLinkedPilot(resource.data.userId)
      );

      allow create: if request.auth != null
        && (
          request.auth.uid == request.resource.data.operatorId ||
          isCompanyAdmin(request.resource.data.operatorId)
        )
        && canManageCrewProfileById(request.resource.data.userId);

      allow update: if request.auth != null
        && (isOperatorTrainingOwner(resource.data) || isCompanyAdmin(resource.data.operatorId))
        && request.resource.data.operatorId == resource.data.operatorId
        && request.resource.data.userId == resource.data.userId;

      allow delete: if request.auth != null
        && (isOperatorTrainingOwner(resource.data) || isCompanyAdmin(resource.data.operatorId));
    }

    // CREW PROFILES (Web operator-owned source of truth)
    match /crew_profiles/{crewProfileId} {
      allow read: if request.auth != null && (
        request.auth.uid == resource.data.operatorId ||
        request.auth.uid == resource.data.pilotUid ||
        isCompanyAdmin(resource.data.operatorId)
      );

      allow create: if request.auth != null
        && (
          request.auth.uid == request.resource.data.operatorId ||
          isCompanyAdmin(request.resource.data.operatorId)
        );

      allow update: if request.auth != null
        && (
          request.auth.uid == resource.data.operatorId ||
          isCompanyAdmin(resource.data.operatorId)
        )
        && request.resource.data.operatorId == resource.data.operatorId;

      allow delete: if request.auth != null
        && (
          request.auth.uid == resource.data.operatorId ||
          isCompanyAdmin(resource.data.operatorId)
        );
    }

    // CREW LINK CODES (Web operator-generated 5-minute linking codes)
    match /crew_link_codes/{tokenId} {
      allow read: if request.auth != null && (
        request.auth.uid == resource.data.operatorId ||
        isCrewProfileLinkedPilot(resource.data.crewProfileId) ||
        isCompanyAdmin(resource.data.operatorId)
      );

      allow create: if request.auth != null
        && (
          request.auth.uid == request.resource.data.operatorId ||
          isCompanyAdmin(request.resource.data.operatorId)
        )
        && canManageCrewProfileById(request.resource.data.crewProfileId);

      allow update: if request.auth != null
        && (
          request.auth.uid == resource.data.operatorId ||
          isCompanyAdmin(resource.data.operatorId)
        )
        && request.resource.data.operatorId == resource.data.operatorId
        && request.resource.data.crewProfileId == resource.data.crewProfileId;

      allow delete: if request.auth != null
        && (
          request.auth.uid == resource.data.operatorId ||
          isCompanyAdmin(resource.data.operatorId)
        );
    }

    // USER DOCUMENTS
    match /user_documents/{docId} {
      allow read: if request.auth != null;

      allow delete: if request.auth != null
        && (isOwner(resource.data) || isLinkedOperator(resource.data.userId) || canManageCrewProfileById(resource.data.userId));

      allow create: if request.auth != null
        && (isOwner(request.resource.data) || isLinkedOperator(request.resource.data.userId) || canManageCrewProfileById(request.resource.data.userId))
        && hasValidAttachments(request.resource.data);

      allow update: if request.auth != null
        && (isOwner(resource.data) || isLinkedOperator(resource.data.userId) || canManageCrewProfileById(resource.data.userId))
        && request.resource.data.userId == resource.data.userId
        && hasValidAttachments(request.resource.data);

      // Subcollection for immutable edit logs
      match /edit_logs/{logId} {
        allow create: if request.auth != null && (
          isOwner(get(/databases/$(database)/documents/user_documents/$(docId)).data) ||
          isLinkedOperator(get(/databases/$(database)/documents/user_documents/$(docId)).data.userId) ||
          canManageCrewProfileById(get(/databases/$(database)/documents/user_documents/$(docId)).data.userId)
        );
        allow read, update, delete: if false;
      }
    }

    // CONNECTION REQUESTS
    match /connection_requests/{requestId} {
      allow create: if request.auth != null
        && request.resource.data.requesterId == request.auth.uid;

      allow read: if request.auth != null && (
        request.auth.uid == resource.data.recipientId ||
        request.auth.uid == resource.data.requesterId ||
        isCompanyAdmin(resource.data.requesterId)
      );

      allow update: if request.auth != null
        && request.auth.uid == resource.data.recipientId;

      allow delete: if false;
    }

    // ACCESS CODES
    // Android writes access_codes/{pilotId} = {code, expiresAt}; webapp writes
    // access_codes/{codeId} = {pilotId, code, expiresAt}. Both are supported here.
    match /access_codes/{codeId} {
      allow read: if request.auth != null && (
        request.auth.uid == codeId ||
        request.auth.uid == resource.data.pilotId ||
        isLinkedOperator(resource.data.pilotId)
      );

      allow create: if request.auth != null && (
        request.auth.uid == codeId ||
        request.auth.uid == request.resource.data.pilotId ||
        isLinkedOperator(request.resource.data.pilotId)
      );

      allow update: if request.auth != null && (
        request.auth.uid == codeId ||
        request.auth.uid == resource.data.pilotId
      );

      allow delete: if request.auth != null && (
        request.auth.uid == codeId ||
        request.auth.uid == resource.data.pilotId ||
        isLinkedOperator(resource.data.pilotId)
      );
    }

    // AIRCRAFT (FLEET) COLLECTION
    match /aircraft/{reg} {
      allow read, write: if request.auth != null;
    }

    // ══════════════════════════════════════════════
    // COMPANY WORKSPACE (webapp manages, Android links)
    // ══════════════════════════════════════════════

    // ADMIN USERS (server-provisioned web administrator grants)
    match /admin_users/{uid} {
      allow read: if request.auth != null && request.auth.uid == uid;
      allow write: if false;
      allow delete: if false;
    }

    // COMPANIES (admins manage settings; only the owner can delete)
    match /companies/{companyId} {
      allow read: if request.auth != null;
      allow create: if request.auth != null && request.auth.uid == companyId;
      allow update: if request.auth != null && isCompanyAdmin(companyId);
      allow delete: if request.auth != null && request.auth.uid == companyId;
    }

    // COMPANY ACCOUNTS (P4 Stage 1: self-read + admin roster read; no open read)
    // Reads: company admin retains full roster access (Settings accounts
    // table, crew invite email lookup); any authenticated user may read ONLY
    // their own document (doc-ID match covers P2 uid-keyed member rows and
    // pilot rows keyed by pilotUid). Members can no longer enumerate rosters.
    // Writes: UNCHANGED (admin-only). PUBLISH STATUS: doc-only — console
    // publish explicitly deferred until deployed-rule parity is verified.
    match /company_accounts/{accountId} {
      allow read: if request.auth != null && (
        isCompanyAdmin(resource.data.companyId) ||
        request.auth.uid == accountId
      );
      allow create: if request.auth != null && isCompanyAdmin(request.resource.data.companyId);
      allow update: if request.auth != null && isCompanyAdmin(resource.data.companyId);
      allow delete: if request.auth != null && isCompanyAdmin(resource.data.companyId);
    }

    // COMPANY INVITES (5-minute 6-digit codes)
    match /company_invites/{code} {
      allow read: if request.auth != null && (
        isCompanyAdmin(resource.data.companyId) ||
        resource.data.usedBy == null
      );
      allow create: if request.auth != null && isCompanyAdmin(request.resource.data.companyId);
      allow update: if request.auth != null && (
        (isCompanyAdmin(resource.data.companyId) && resource.data.usedBy == null) ||
        (resource.data.usedBy == null && request.resource.data.usedBy != null && request.resource.data.usedAt != null)
      );
      allow delete: if request.auth != null && isCompanyAdmin(resource.data.companyId);
    }

    // COMPANY USERS: all registry operations run through owner/admin-checked
    // Cloud Functions using the Admin SDK. Never expose hashes or permit a
    // client to bypass pilot provenance and account status validation.
    match /company_users/{userId} {
      allow read, create, update, delete: if false;
    }

    // COMPANY MEMBERSHIPS (Android link record, keyed by the anonymous company-session uid).
    // Created during invite redemption and immutable afterwards.
    match /company_members/{memberUid} {
      allow read: if request.auth != null && request.auth.uid == memberUid;
      allow create: if request.auth != null && request.auth.uid == memberUid;
      allow update, delete: if false;
    }

    // EXPIRY REMINDER LOGS (server-only dedupe log).
    // Written by Cloud Functions via Admin SDK (bypasses rules). Clients can
    // read for audit but must never write — a client-written "sent" entry
    // would silently suppress a real reminder.
    match /companies/{companyId}/reminder_logs/{logId} {
      allow read: if request.auth != null && (
        isCompanyAdmin(companyId) ||
        isCompanyAccountMember(companyId)
      );
      allow create, update, delete: if false;
    }

    // Manual data, including acknowledgement history, is written directly
    // only by company admins. User acknowledgements go through authenticated
    // callables so user IDs and timestamps cannot be supplied by the client.
    match /companies/{companyId}/manuals/{document=**} {
      allow read: if request.auth != null && (
        isCompanyAdmin(companyId) ||
        isCompanyAccountMember(companyId) ||
        isCompanyMember(companyId) ||
        hasCompanyModulePermission(companyId, 'manuals', 'view')
      );
      allow create, update, delete: if request.auth != null && isCompanyAdmin(companyId);
    }

    // COMPANY MODULE SUBCOLLECTIONS: companies/{companyId}/{module}/{docId}
    // Covers reminder_settings/current (company-editable) and
    // reminder_runs/* (server-written, company-readable) via the generic rule.
    match /companies/{companyId}/{module}/{document=**} {
      allow read: if request.auth != null && (
        isCompanyAdmin(companyId) ||
        isCompanyAccountMember(companyId) ||
        isCompanyMember(companyId) ||
        hasCompanyModulePermission(companyId, module, 'view')
      );
      allow create, update, delete: if request.auth != null
        && module != 'reminder_logs'
        && module != 'manuals'
        && (isCompanyAdmin(companyId) || hasCompanyModulePermission(companyId, module, 'edit'));
    }
  }
}

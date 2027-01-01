import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Text } from 'react-native';
import { LocalDraftList } from '../src/LocalDraftList';
import * as DocumentPicker from 'expo-document-picker';
import { MAX_EXPENSE_RECEIPTS } from '@vsp/shared';
import { api, newKey } from '../src/api';
import { captureCompressedPhoto, uploadPersistedPhoto } from '../src/media';
import { parseMajorToMinor } from '../src/money';
import { useAppBack } from '../src/navigation/useAppBack';
import { persistMediaFile } from '../src/offline/files';
import { keys, queryClient } from '../src/query';
import { hasPermission } from '../src/role';
import { BootGate } from '../src/screens/Gate';
import { useSession } from '../src/session';
import { type } from '../src/theme';
import { IntakeAttachmentList } from '../src/notes/NotesView';
import { uploadIntakeFile } from '../src/upload';
import { Button, Card, EmptyState, ErrorState, Header, LoadingState, Screen, TextField } from '../src/ui';

type ReceiptDraft = { localId: string; localUri: string; kind: 'image' | 'document'; originalName: string; attachmentId?: string };
type ExpenseRow = { id: string; number: string; amountMinor: number; description: string; status: string; date: string; receipts?: { id: string; mime?: string; size?: number; kind?: string | null; originalName?: string | null }[] };

export default function ExpensesRoute() {
  const session = useSession();
  const goBack = useAppBack();
  const canList = hasPermission(session.workspace, 'expenses.create') || hasPermission(session.workspace, 'expenses.approve') || hasPermission(session.workspace, 'expenses.post');
  const [categoryName, setCategoryName] = useState('');
  const [ledgerCode, setLedgerCode] = useState('');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [receipts, setReceipts] = useState<ReceiptDraft[]>([]);
  const [formError, setFormError] = useState('');
  const list = useQuery({
    queryKey: keys.expenses,
    enabled: canList,
    queryFn: async () => (await api<ExpenseRow[]>('/expenses')).data
  });

  async function approve(id: string) {
    await api(`/expenses/${id}/approve`, { method: 'POST' });
    await queryClient.invalidateQueries({ queryKey: keys.expenses });
  }

  async function post(id: string) {
    await api(`/expenses/${id}/post`, { method: 'POST' });
    await queryClient.invalidateQueries({ queryKey: keys.expenses });
  }

  async function addPhoto() {
    if (receipts.length >= MAX_EXPENSE_RECEIPTS) return;
    const captured = await captureCompressedPhoto();
    setReceipts(current => [...current, { localId: newKey(), localUri: captured.uri, kind: 'image', originalName: 'receipt.jpg' }]);
  }

  async function addDocument() {
    if (receipts.length >= MAX_EXPENSE_RECEIPTS) return;
    const picked = await DocumentPicker.getDocumentAsync({ type: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'], copyToCacheDirectory: true, multiple: false });
    if (picked.canceled || !picked.assets?.[0]?.uri) return;
    const asset = picked.assets[0];
    const localUri = await persistMediaFile(asset.uri, `expense-${Date.now()}`, (asset.name.split('.').pop() || 'pdf').toLowerCase());
    setReceipts(current => [...current, { localId: newKey(), localUri, kind: asset.mimeType?.startsWith('image/') ? 'image' : 'document', originalName: asset.name }]);
  }

  async function createExpense() {
    setFormError('');
    try {
      const amountMinor = parseMajorToMinor(amount);
      if (!categoryName.trim() || !ledgerCode.trim()) throw new Error('Category name and ledger code are required.');
      if (amountMinor == null || amountMinor <= 0) throw new Error('Enter the amount in major units, for example 12.50');
      if (!description.trim()) throw new Error('A description is required.');
      const receiptAttachmentIds: string[] = [];
      for (const receipt of receipts) {
        if (receipt.attachmentId) {
          receiptAttachmentIds.push(receipt.attachmentId);
          continue;
        }
        let attachmentId = '';
        if (receipt.kind === 'image') attachmentId = await uploadPersistedPhoto(receipt.localUri, 'expense');
        else {
          const uploaded = await uploadIntakeFile({ uri: receipt.localUri, clientUploadId: receipt.localId, kind: 'document', originalName: receipt.originalName, category: 'expense' });
          attachmentId = uploaded.id;
        }
        receiptAttachmentIds.push(attachmentId);
        setReceipts(current => current.map(item => item.localId === receipt.localId ? { ...item, attachmentId } : item));
      }
      const category = await api<{ id: string }>('/expense-categories', {
        method: 'POST',
        body: { name: categoryName.trim(), ledgerCode: ledgerCode.trim() }
      });
      await api('/expenses', {
        method: 'POST',
        body: { categoryId: category.data.id, amountMinor, description: description.trim(), receiptAttachmentIds }
      });
      setCategoryName('');
      setLedgerCode('');
      setAmount('');
      setDescription('');
      setReceipts([]);
      await queryClient.invalidateQueries({ queryKey: keys.expenses });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Expense could not be submitted');
    }
  }

  return (
    <BootGate>
      <Screen>
        <Header title="Expenses" subtitle="Expense posting stays online" onBack={goBack} />
        {!canList ? <EmptyState title="Expenses are not available" /> : null}
        {canList && hasPermission(session.workspace, 'expenses.create') ? (
          <Card>
            <Text style={type.section}>Submit expense</Text>
            <Text style={type.meta}>There is no category list API, so a category is created with this submission. Expense posting stays online. Receipts are optional, maximum 6.</Text>
            <TextField label="Category name" value={categoryName} onChangeText={setCategoryName} />
            <TextField label="Ledger code" value={ledgerCode} onChangeText={setLedgerCode} />
            <TextField label="Amount" keyboardType="decimal-pad" value={amount} onChangeText={setAmount} />
            <TextField label="Description" value={description} onChangeText={setDescription} />
            <LocalDraftList items={receipts} onRemove={localId => setReceipts(current => current.filter(item => item.localId !== localId))} />
            {receipts.length < MAX_EXPENSE_RECEIPTS ? <Button label="Add receipt photo" tone="secondary" onPress={() => { addPhoto().catch(err => setFormError(err instanceof Error ? err.message : 'The photo could not be added.')); }} /> : null}
            {receipts.length < MAX_EXPENSE_RECEIPTS ? <Button label="Add receipt PDF" tone="secondary" onPress={() => { addDocument().catch(err => setFormError(err instanceof Error ? err.message : 'The document could not be added.')); }} /> : null}
            <Button label="Submit expense" disabled={!session.online} onPress={createExpense} />
            {formError ? <Text style={{ color: '#EA5455' }}>{formError}</Text> : null}
          </Card>
        ) : null}
        {list.isLoading ? <LoadingState /> : null}
        {list.error ? <ErrorState message={list.error instanceof Error ? list.error.message : 'Could not load expenses'} onRetry={() => list.refetch()} /> : null}
        {(list.data ?? []).length === 0 && !list.isLoading && canList ? <EmptyState title="No expenses" /> : null}
        {(list.data ?? []).map(row => (
          <Card key={row.id}>
            <Text style={type.section}>{row.number}</Text>
            <Text style={type.body}>{row.description}</Text>
            <Text style={type.meta}>{row.status} · {row.date} · {row.amountMinor}</Text>
            <IntakeAttachmentList attachments={row.receipts} title="Receipts" />
            {row.status === 'submitted' && hasPermission(session.workspace, 'expenses.approve') ? (
              <Button label="Approve" disabled={!session.online} onPress={() => approve(row.id)} />
            ) : null}
            {row.status === 'approved' && hasPermission(session.workspace, 'expenses.post') ? (
              <Button label="Post" disabled={!session.online} onPress={() => post(row.id)} />
            ) : null}
          </Card>
        ))}
      </Screen>
    </BootGate>
  );
}

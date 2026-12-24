import type { Simplify } from '../../utils';
import type { Column, DiffEntities, Table, TableFull, View } from './ddl';

export interface CreateTable {
	type: 'create_table';
	table: TableFull;
}

export interface DropTable {
	type: 'drop_table';
	table: string;
}

export interface RenameTable {
	type: 'rename_table';
	from: string;
	to: string;
}

export interface AddColumn {
	type: 'add_column';
	column: Column;
}

export interface DropColumn {
	type: 'drop_column';
	column: Column;
}

export interface RenameColumn {
	type: 'rename_column';
	table: string;
	from: string;
	to: string;
}

export interface AlterColumn {
	type: 'alter_column';
	diff: DiffEntities['columns'];
	column: Column;
	origin: {
		column: string;
		table: string;
	};
}

export interface AlterTable {
	type: 'alter_table';
	diff: DiffEntities['tables'];
	table: Table;
}

export interface CreateView {
	type: 'create_view';
	view: View;
}

export interface DropView {
	type: 'drop_view';
	view: View;
}

export interface RenameView {
	type: 'rename_view';
	from: string;
	to: string;
}

export interface AlterView {
	type: 'alter_view';
	diff: DiffEntities['views'];
	view: View;
}

export type JsonStatement =
	| CreateTable
	| DropTable
	| RenameTable
	| AddColumn
	| DropColumn
	| RenameColumn
	| AlterColumn
	| AlterTable
	| CreateView
	| DropView
	| RenameView
	| AlterView;

export const prepareStatement = <
	TType extends JsonStatement['type'],
	TStatement extends Extract<JsonStatement, { type: TType }>,
>(
	type: TType,
	args: Omit<TStatement, 'type'>,
): Simplify<TStatement> => {
	return {
		type,
		...args,
	} as TStatement;
};
